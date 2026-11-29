import { db } from "@/lib/db";
import type { Viewer } from "@/lib/auth/viewer";
import { canEditMedia } from "@/lib/auth/ownership";
import { visibleMediaWhere } from "@/lib/auth/access";
import { photoUrl } from "@/lib/photos/urls";
import { listPeople, personMedia, type PersonCard } from "@/lib/people/queries";
import { APP_PAGE, toAppItem } from "./album";

/*
 * The album's people and pets as the phone app is told about them, and who is on one photograph. Members only, as
 * the People pages are. Somebody who asked to be forgotten is never offered: their record is either gone already or
 * on its way out (a forget waiting for the album's key), or they kept only their name on the photographs already
 * confirmed, which is all the app shows of them.
 */

export type AppPerson = { id: string; name: string; kind: "HUMAN" | "PET"; detail: string; photos: number; picture: { thumb: string; medium: string } | null; page: string };

/** What the People page says under a name: a relationship, or what kind of pet it is. */
function detailOf(p: Pick<PersonCard, "kind" | "relationship" | "isFlock" | "species">): string {
  if (p.kind === "PET") return p.isFlock ? "flock" : (p.species?.toLowerCase() ?? "pet");
  return p.relationship ?? "";
}

function toAppPerson(p: PersonCard): AppPerson {
  return {
    id: p.id,
    name: p.name,
    kind: p.kind,
    detail: detailOf(p),
    photos: p.photoCount,
    picture: p.sample ? { thumb: photoUrl(p.sample, "thumb"), medium: photoUrl(p.sample, "medium") } : null,
    page: `/people/${p.id}`,
  };
}

/** Everybody named, then the pets, each by name, as the People page lists them; nobody who asked to be forgotten. */
export async function appPeople(): Promise<{ people: AppPerson[]; pets: AppPerson[] }> {
  // Forgetting marks them opted out before anything else, whether it finishes at once or waits for the key.
  const everyone = (await listPeople()).filter((p) => !p.optedOut);
  return { people: everyone.filter((p) => p.kind === "HUMAN").map(toAppPerson), pets: everyone.filter((p) => p.kind === "PET").map(toAppPerson) };
}

/** One person's or pet's finished items, oldest first, a page at a time (`from` counts items). Null when not to be shown. */
export async function appPersonPage(viewer: Viewer & { kind: "user" }, personId: string, from: number) {
  const person = await db.person.findUnique({ where: { id: personId }, select: { id: true, name: true, kind: true, relationship: true, isFlock: true, species: true, optedOutAt: true } });
  if (!person || person.optedOutAt) return null;
  const items = (await personMedia(viewer, personId)).filter((p) => p.status === "READY");
  const page = items.slice(from, from + APP_PAGE);
  return {
    person: { id: person.id, name: person.name, kind: person.kind, detail: detailOf(person), photos: items.length, page: `/people/${person.id}` },
    items: page.map((p) => ({ ...toAppItem(p), mine: canEditMedia(viewer.user, p) })),
    total: items.length,
    next: from + page.length < items.length ? from + page.length : null,
  };
}

type Box = [number, number, number, number];

/**
 * Who is on one photograph, for the app's "Who's in it": the names the photo page shows in its chips, and, for
 * whoever may change the photograph (its uploader, or an admin), who can be added. Null when there is no such item.
 */
export async function appPhotoTags(viewer: Viewer & { kind: "user" }, photoId: string) {
  const photo = await db.photo.findFirst({ where: { AND: [{ id: photoId }, visibleMediaWhere(viewer)] }, select: { id: true, uploaderId: true, width: true, height: true, imageVersion: true } });
  if (!photo) return null;
  const canEdit = canEditMedia(viewer.user, photo);
  // As the photo page's chips: a face or a tag that is somebody, and confirmed. A detection the family said is no
  // face at all is nobody. A forget still waiting for the album's key has already begun taking them off.
  const faces = await db.face.findMany({
    where: { photoId, status: "CONFIRMED", personId: { not: null }, person: { forgetPendingAt: null } },
    orderBy: { confidence: "desc" },
    select: { box: true, confidence: true, person: { select: { id: true, name: true, kind: true } } },
  });
  const tags = new Map<string, { personId: string; name: string; kind: "HUMAN" | "PET"; box: Box | null; hand: boolean }>();
  for (const f of faces) {
    const p = f.person!;
    const box = f.box as Box;
    // A pet's tag covers the whole picture, and says nothing about where in it they are.
    const where = box && !(box[2] >= 1 && box[3] >= 1) ? box : null;
    const had = tags.get(p.id);
    if (!had) tags.set(p.id, { personId: p.id, name: p.name, kind: p.kind, box: where, hand: f.confidence === 0 });
    else if (!had.box && where) had.box = where;
  }
  // Who may be added: everybody named who has not asked to be forgotten, and every pet, as the photo page offers.
  const choices = canEdit
    ? await db.person.findMany({ where: { optedOutAt: null, forgetPendingAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true, kind: true } })
    : [];
  return {
    photo: { id: photo.id, width: photo.width, height: photo.height, medium: photoUrl(photo, "medium") },
    canEdit,
    tags: [...tags.values()],
    people: choices.filter((c) => c.kind === "HUMAN").map((c) => ({ id: c.id, name: c.name })),
    pets: choices.filter((c) => c.kind === "PET").map((c) => ({ id: c.id, name: c.name })),
  };
}
