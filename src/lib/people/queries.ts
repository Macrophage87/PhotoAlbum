import { db } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { NOT_TRASHED } from "@/lib/photos/trash";
import type { Viewer, ViewerUser } from "@/lib/auth/viewer";
import { canEditMedia, isAdmin } from "@/lib/auth/ownership";
import { visibleMediaWhere } from "@/lib/auth/access";
import { photoCardSelect } from "@/lib/photos/queries";
import { isMinor, minorsCheckPasses } from "./consent";
import { readableTitle } from "@/lib/photos/readable-text";

export type PersonCard = { id: string; name: string; kind: "HUMAN" | "PET"; species: string | null; isFlock: boolean; relationship: string | null; faceIndexing: boolean; pendingDecision: boolean; optedOut: boolean; basis: "birthday" | "attestation" | "none"; minor: boolean; photoCount: number; sample: { id: string; imageVersion: number } | null };

export async function listPeople(): Promise<PersonCard[]> {
  // Counted in the database rather than by loading every face: a person on thousands of photographs is one row here.
  // A face on a photograph in the trash is not a face the album still has: it counts for nothing and is never the
  // picture shown for somebody, which is how a trashed photograph used to go on looking out of the People page.
  // A pet the animal matcher found and somebody agreed with is on those photographs as surely as a tagged one.
  const [people, counts] = await Promise.all([
    db.person.findMany({ orderBy: { name: "asc" } }),
    db.$queryRaw<{ personId: string; n: number; sampleId: string | null; sampleImageVersion: number | null }[]>`
      WITH seen AS (
        SELECT "personId", "photoId" FROM "Face" WHERE status = 'CONFIRMED' AND "personId" IS NOT NULL
        UNION
        SELECT "personId", "photoId" FROM "AnimalDetection" WHERE status = 'CONFIRMED' AND "personId" IS NOT NULL
      )
      SELECT s."personId", count(*)::int AS n,
        (array_agg(p.id ORDER BY p."takenAt" NULLS LAST, p.id) FILTER (WHERE p.status = 'READY'))[1] AS "sampleId",
        (array_agg(p."imageVersion" ORDER BY p."takenAt" NULLS LAST, p.id) FILTER (WHERE p.status = 'READY'))[1] AS "sampleImageVersion"
      FROM seen s JOIN "Photo" p ON p.id = s."photoId" AND p."trashedAt" IS NULL
      GROUP BY s."personId"`,
  ]);
  const byPerson = new Map(counts.map((c) => [c.personId, c]));
  return people.map((p) => {
    const c = byPerson.get(p.id);
    return { id: p.id, name: p.name, kind: p.kind, species: p.species, isFlock: p.isFlock, relationship: p.relationship, faceIndexing: p.faceIndexing, pendingDecision: p.pendingDecision, optedOut: Boolean(p.optedOutAt), basis: p.adultAttestedAt ? "attestation" : p.birthday && minorsCheckPasses(p) ? "birthday" : "none", minor: isMinor(p), photoCount: c?.n ?? 0, sample: c?.sampleId && c.sampleImageVersion !== null ? { id: c.sampleId, imageVersion: c.sampleImageVersion } : null };
  });
}

export type ClusterFace = { faceId: string; photoId: string; imageVersion: number; width: number | null; height: number | null; box: [number, number, number, number]; /** On a photograph this member may say who is in: theirs, or any for an admin. */ editable: boolean };
export type UnnamedCluster = {
  id: string;
  faceCount: number;
  faces: ClusterFace[];
  /** How many of the group's faces this member may name: those on their own uploads, or all of them for an admin. */
  editableCount: number;
  oldest: Date;
  /** The named person this group most resembles, when one is close enough to be worth offering. */
  looksLike: { id: string; name: string; kind: "HUMAN" | "PET"; similarity: number } | null;
};

/** How alike two groups must be before the album will suggest they are the same person. Below this it says nothing. */
export const SUGGEST_THRESHOLD = 0.45;

/** How many faces of one group are shown at once: enough to pick out the cousin who does not belong, not a whole page. */
export const CLUSTER_FACE_LIMIT = 24;

/**
 * Unnamed groups, largest first, with the faces themselves — all of them up to a screenful, not a sample. You
 * cannot say "that one is not her" about a face you were never shown, and among relatives who look alike that is
 * the difference between naming a group and naming it wrongly.
 */
export async function listUnnamedClusters(user: Pick<ViewerUser, "id" | "role"> | null = null): Promise<UnnamedCluster[]> {
  const clusters = await db.faceCluster.findMany({
    where: { personId: null },
    orderBy: { faceCount: "desc" },
    include: {
      faces: {
        // Filtered in the query, not afterwards: taking the first few and then dropping the unfinished ones used to
        // leave a group with nothing to show at all.
        where: { status: { in: ["DETECTED", "REJECTED"] }, photo: { ...NOT_TRASHED, status: "READY" } },
        take: CLUSTER_FACE_LIMIT,
        orderBy: { confidence: "desc" },
        select: { id: true, photoId: true, box: true, createdAt: true, photo: { select: { imageVersion: true, width: true, height: true, uploaderId: true } } },
      },
    },
  });
  const usable = clusters.filter((c) => c.faces.length);
  const [suggestions, own] = await Promise.all([suggestedPeople(usable.map((c) => c.id)), editableFaceCounts(usable.map((c) => c.id), user)]);
  return usable.map((c) => ({
    id: c.id,
    faceCount: c.faceCount,
    oldest: c.faces.reduce((m, f) => (f.createdAt < m ? f.createdAt : m), c.faces[0].createdAt),
    looksLike: suggestions.get(c.id) ?? null,
    editableCount: user && isAdmin(user) ? c.faceCount : own.get(c.id) ?? 0,
    faces: c.faces.map((f) => ({ faceId: f.id, photoId: f.photoId, imageVersion: f.photo.imageVersion, width: f.photo.width, height: f.photo.height, box: f.box as [number, number, number, number], editable: canEditMedia(user, f.photo) })),
  }));
}

/** Per group, how many of its faces (every one naming it would name, not only those shown) are on this member's uploads. */
async function editableFaceCounts(clusterIds: string[], user: Pick<ViewerUser, "id" | "role"> | null): Promise<Map<string, number>> {
  if (!user || isAdmin(user) || !clusterIds.length) return new Map();
  const rows = await db.face.groupBy({ by: ["clusterId"], where: { clusterId: { in: clusterIds }, photo: { uploaderId: user.id } }, _count: { _all: true } });
  return new Map(rows.map((r) => [r.clusterId!, r._count._all]));
}

/**
 * The named person each unnamed group is nearest to, by the groups' own centroids.
 *
 * One person routinely ends up in several groups — a different decade, a beard, a bad light — and the album should
 * offer to put them together rather than leave the family to notice. Nothing is decided here: it is a suggestion
 * beside a button, and the family says yes.
 */
async function suggestedPeople(clusterIds: string[]): Promise<Map<string, { id: string; name: string; kind: "HUMAN" | "PET"; similarity: number }>> {
  const out = new Map<string, { id: string; name: string; kind: "HUMAN" | "PET"; similarity: number }>();
  if (!clusterIds.length) return out;
  const rows = await db.$queryRaw<{ clusterId: string; id: string; name: string; kind: "HUMAN" | "PET"; similarity: number }[]>`
    SELECT u.id AS "clusterId", p.id, p.name, p.kind::text AS kind, best.similarity
    FROM "FaceCluster" u
    CROSS JOIN LATERAL (
      SELECT fc."personId", 1 - (fc.centroid <=> u.centroid) AS similarity
      FROM "FaceCluster" fc JOIN "Person" cand ON cand.id = fc."personId"
      -- Recognising somebody is the same act whether it ends in a proposal or in "Looks like": only people an admin
      -- has turned recognition on for, as the matcher does. A member-named group keeps its templates while it waits
      -- for that decision, and they are not to be matched against anything meanwhile.
      WHERE cand."faceIndexing" AND cand.kind = 'HUMAN' AND cand."optedOutAt" IS NULL AND fc.centroid IS NOT NULL
      ORDER BY fc.centroid <=> u.centroid
      LIMIT 1
    ) best
    JOIN "Person" p ON p.id = best."personId"
    WHERE u.id IN (${Prisma.join(clusterIds)}) AND u.centroid IS NOT NULL AND best.similarity >= ${SUGGEST_THRESHOLD}`;
  for (const r of rows) out.set(r.clusterId, { id: r.id, name: r.name, kind: r.kind, similarity: Number(r.similarity) });
  return out;
}

/** Media a person appears in, over time, restricted to what the viewer may see. */
export async function personMedia(viewer: Viewer, personId: string) {
  return db.photo.findMany({ where: personMediaWhere(viewer, personId), orderBy: PERSON_MEDIA_ORDER, select: photoCardSelect });
}

/** Which items a person or pet is in, for this viewer. */
function personMediaWhere(viewer: Viewer, personId: string): Prisma.PhotoWhereInput {
  // Both routes to a photograph count, as in idsWithPerson: a tag or confirmed face, or a confirmed animal match.
  return { AND: [visibleMediaWhere(viewer), { OR: [{ faces: { some: { personId, status: "CONFIRMED" } } }, { animals: { some: { personId, status: "CONFIRMED" } } }] }] };
}

/** Oldest first; the id settles two taken in the same second (or with no date), so pages never repeat or skip one. */
const PERSON_MEDIA_ORDER = [{ takenAt: "asc" }, { id: "asc" }] satisfies Prisma.PhotoOrderByWithRelationInput[];

/** One page of the finished items a person or pet is in, and how many there are in all: only that page is read. */
export async function personMediaPage(viewer: Viewer, personId: string, skip: number, take: number) {
  const where = { AND: [personMediaWhere(viewer, personId), { status: "READY" as const }] } satisfies Prisma.PhotoWhereInput;
  const [items, total] = await Promise.all([db.photo.findMany({ where, orderBy: PERSON_MEDIA_ORDER, skip, take, select: photoCardSelect }), db.photo.count({ where })]);
  return { items, total };
}

export type FaceCounts = { templates: number; unnamed: number; people: number; nextPurge: Date | null };

export async function faceCounts(retentionDays: number): Promise<FaceCounts> {
  const [templates, unnamed, people, oldest] = await Promise.all([
    db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "Face" WHERE embedding IS NOT NULL`.then((r) => r[0]?.n ?? 0),
    db.face.count({ where: { personId: null } }),
    db.person.count(),
    db.face.findFirst({ where: { personId: null }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
  ]);
  return { templates, unnamed, people, nextPurge: oldest ? new Date(oldest.createdAt.getTime() + retentionDays * 86_400_000) : null };
}

/** Who needs an admin's decision: member-named clusters, and people the nightly job found have turned 18. */
export async function needsDecision() {
  return db.person.findMany({ where: { kind: "HUMAN", pendingDecision: true }, orderBy: { name: "asc" } });
}

/** Confirmed people on one photo, for members-only chips. */
export async function peopleOnPhoto(photoId: string) {
  // A detection the family has said is not a face at all (a statue, a portrait on the wall) is not a person on this
  // photograph and is never offered as one.
  const faces = await db.face.findMany({ where: { photoId, status: { not: "NOT_A_FACE" } }, select: { id: true, box: true, status: true, confidence: true, person: { select: { id: true, name: true, kind: true } }, proposedPerson: { select: { id: true, name: true } }, cluster: { select: { id: true } } }, orderBy: { confidence: "desc" } });
  return faces.map((f) => ({ id: f.id, box: f.box as [number, number, number, number], status: f.status, hand: f.confidence === 0, person: f.person, proposedPerson: f.proposedPerson, clusterId: f.cluster?.id ?? null }));
}

export type ProposalRow = { faceId: string; photo: { id: string; imageVersion: number }; box: [number, number, number, number]; person: { id: string; name: string; kind: "HUMAN" | "PET" }; label: string; childhood: boolean; /** Whether this member may answer it: the photograph's uploader, or an admin. */ editable: boolean };

/** Open proposals for some photos (or all), oldest first, marked with whether `user` may answer each. */
export async function proposalsFor(photoIds?: string[], user: Pick<ViewerUser, "id" | "role"> | null = null): Promise<ProposalRow[]> {
  const faces = await answerableFirst(user, (photo, take) => db.face.findMany({
    where: { status: "PROPOSED", proposedPersonId: { not: null }, photo, ...(photoIds ? { photoId: { in: photoIds } } : {}) },
    orderBy: { createdAt: "asc" },
    take,
    select: { id: true, box: true, confidence: true, ageAtCaptureYears: true, photo: { select: { id: true, uploaderId: true, imageVersion: true, caption: true, title: true, membersTitle: true, originalName: true, takenAt: true, estimatedDate: true } }, proposedPerson: { select: { id: true, name: true, kind: true, birthday: true } } },
  }));
  const rows: ProposalRow[] = faces.map((f) => {
    const p = f.proposedPerson!;
    const date = f.photo.takenAt ?? f.photo.estimatedDate;
    const age = p.birthday && date ? Math.floor((date.getTime() - p.birthday.getTime()) / (365.25 * 86_400_000)) : null;
    const label = f.confidence === 0 ? `named in the notes on ${f.photo.caption ?? readableTitle(f.photo, true) ?? f.photo.originalName}` : age !== null ? `about ${age} years old in ${f.photo.caption ?? readableTitle(f.photo, true) ?? f.photo.originalName}` : (f.photo.caption ?? readableTitle(f.photo, true) ?? f.photo.originalName);
    return { faceId: f.id, photo: { id: f.photo.id, imageVersion: f.photo.imageVersion }, box: f.box as [number, number, number, number], person: { id: p.id, name: p.name, kind: p.kind }, label, childhood: age !== null && age < 13, editable: canEditMedia(user, f.photo) };
  });
  // Animal proposals ride in the same list under an `animal:` id; the actions tell the two apart by the prefix.
  const animals = await answerableFirst(user, (photo, take) => db.animalDetection.findMany({
    where: { status: "PROPOSED", proposedPersonId: { not: null }, photo, ...(photoIds ? { photoId: { in: photoIds } } : {}) },
    orderBy: { createdAt: "asc" },
    take,
    select: { id: true, box: true, species: true, createdAt: true, photo: { select: { id: true, uploaderId: true, imageVersion: true, caption: true, title: true, membersTitle: true, originalName: true } }, proposedPerson: { select: { id: true, name: true, kind: true } } },
  }));
  for (const a of animals) {
    const p = a.proposedPerson!;
    rows.push({ faceId: `animal:${a.id}`, photo: { id: a.photo.id, imageVersion: a.photo.imageVersion }, box: a.box as [number, number, number, number], person: { id: p.id, name: p.name, kind: p.kind }, label: `a ${a.species.toLowerCase()} spotted in ${a.photo.caption ?? readableTitle(a.photo, true) ?? a.photo.originalName}`, childhood: false, editable: canEditMedia(user, a.photo) });
  }
  // The ones this member can answer come first; sort is stable, so each part stays oldest first.
  return rows.sort((a, b) => Number(b.editable) - Number(a.editable));
}

/** How many proposals of each kind a list holds at most. */
const PROPOSAL_LIMIT = 200;

/**
 * Read up to the limit with this member's own photographs first, then anybody's. Only the uploader (or an admin)
 * may answer a proposal, and the oldest few hundred in the album could otherwise all be somebody else's, leaving a
 * member a page of questions they cannot answer and none of the ones they can.
 */
async function answerableFirst<T>(user: Pick<ViewerUser, "id" | "role"> | null, read: (photo: Prisma.PhotoWhereInput, take: number) => Promise<T[]>): Promise<T[]> {
  if (!user || isAdmin(user)) return read(NOT_TRASHED, PROPOSAL_LIMIT);
  const own = await read({ ...NOT_TRASHED, uploaderId: user.id }, PROPOSAL_LIMIT);
  if (own.length >= PROPOSAL_LIMIT) return own;
  return [...own, ...(await read({ ...NOT_TRASHED, uploaderId: { not: user.id } }, PROPOSAL_LIMIT - own.length))];
}
