import { z } from "zod";
import { db } from "@/lib/db";
import { claimAnimalsForPet, releaseAnimalsForPet } from "@/lib/pets/proposals";
import { enqueueAnimalMatchAllOpen } from "@/lib/jobs/handlers/detect-animals";
import { canEditMedia, NOT_YOURS } from "@/lib/auth/ownership";
import type { ViewerUser } from "@/lib/auth/viewer";
import { forgetOnPhoto } from "./forget";
import { stampScrubbed } from "./names-changed";
import { rejudgeFromAction } from "@/lib/annotation/rejudge-notice";

/*
 * Saying who is on a photograph by hand: tagging a person where they are in it, tagging a pet, and taking a tag off.
 * The website's actions (src/app/people/actions.ts) and the app's routes (src/app/api/v1/album/people) both come
 * here, so a tag means the same, and is refused for the same reasons, wherever it is made.
 */

type Tagger = Pick<ViewerUser, "id" | "role">;

/**
 * A refusal, with the status a route answers it with. Its message is the one the website has always shown, so the
 * actions throw exactly what they threw before.
 */
export class TagRefusal extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const boxSchema = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0.01).max(1), z.number().min(0.01).max(1)]);

const tagSchema = z
  .object({
    personId: z.string().optional().transform((x) => x || null),
    name: z.string().trim().max(80).optional().transform((x) => x || null),
    // The website sends the box as JSON in a form field; the app sends it as numbers.
    box: z.union([z.string(), z.array(z.unknown())]),
  })
  .refine((x) => Boolean(x.personId || x.name), { message: "Somebody to tag", path: ["name"] });

/** Who to tag (somebody already in the album, or a new name) and where, as the website's form or the app's JSON gives them. */
export type TagInput = { personId?: unknown; name?: unknown; box?: unknown };

/**
 * Tag somebody on a photograph by hand, where they are in it (see tagPersonAt). Naming somebody new this way
 * creates them with nothing switched on — no recognition, no naming in descriptions — because those are an admin's
 * decisions and this is a caption. Returns the person tagged.
 */
export async function tagPersonOnPhoto(user: Tagger, photoId: string, input: TagInput): Promise<{ id: string; name: string; kind: "HUMAN" | "PET" }> {
  // Tagging is done on an item's own page, so it follows the item: its uploader, and admins.
  const owner = await db.photo.findUnique({ where: { id: photoId }, select: { uploaderId: true } });
  if (!owner) throw new TagRefusal("No such item", 404);
  if (!canEditMedia(user, owner)) throw new TagRefusal(NOT_YOURS, 403);
  const v = tagSchema.parse({ personId: input.personId ?? undefined, name: input.name ?? undefined, box: input.box ?? "" });
  const box = boxSchema.parse(typeof v.box === "string" ? JSON.parse(v.box) : v.box);

  const person = v.personId
    ? await db.person.findUniqueOrThrow({ where: { id: v.personId } })
    : await db.person.create({ data: { name: v.name!, kind: "HUMAN", createdById: user.id } });
  if (!v.personId) await rejudgeFromAction({ people: [person.id] });
  // Whether they asked to be forgotten is read under a lock until the tag is written, as confirming a face reads it:
  // a forget that has begun is not tagged onto a photograph it never looked at.
  await db.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw<{ forgetting: boolean }[]>`SELECT ("optedOutAt" IS NOT NULL OR "forgetPendingAt" IS NOT NULL) AS forgetting FROM "Person" WHERE id = ${person.id} FOR SHARE`;
    if (!locked) throw new TagRefusal("That person is no longer in the album", 404);
    if (locked.forgetting) throw new TagRefusal("This person asked to be forgotten", 409);
    // One tag per person per photograph: tagging somebody twice moves their box rather than stacking another.
    const already = await tx.face.findFirst({ where: { photoId, personId: person.id, confidence: 0 }, select: { id: true } });
    // The whole picture is what is sent when nobody pointed at a place ("they are on this one"). It says nothing
    // about where they are, so it does not rub out a place somebody did point at.
    const wholePicture = box[0] === 0 && box[1] === 0 && box[2] === 1 && box[3] === 1;
    if (already && wholePicture) return;
    if (already) await tx.face.update({ where: { id: already.id }, data: { box } });
    else await tx.face.create({ data: { photoId, personId: person.id, status: "CONFIRMED", box, confidence: 0 } });
  });
  if (person.kind === "PET" && (await claimAnimalsForPet(photoId, person.id)) > 0) await enqueueAnimalMatchAllOpen();
  return { id: person.id, name: person.name, kind: person.kind };
}

/**
 * Tag a pet on a photo by hand (see tagPet). Pets are not detected, so the appearance is a whole-image record: a
 * Face row with a full box, no confidence and no template. False when there is no such item.
 */
export async function tagPetOnPhoto(user: Tagger, photoId: string, personId: string): Promise<boolean> {
  // Tagging is done on an item's own page, so it follows the item: its uploader, and admins.
  const owner = await db.photo.findUnique({ where: { id: photoId }, select: { uploaderId: true } });
  if (!owner) return false;
  if (!canEditMedia(user, owner)) throw new TagRefusal(NOT_YOURS, 403);
  const pet = await db.person.findUniqueOrThrow({ where: { id: personId }, select: { kind: true } });
  if (pet.kind !== "PET") throw new TagRefusal("Not a pet", 400);
  const existing = await db.face.findFirst({ where: { photoId, personId, status: "CONFIRMED" }, select: { id: true } });
  if (!existing) await db.face.create({ data: { photoId, personId, status: "CONFIRMED", box: [0, 0, 1, 1], confidence: 0 } });
  // The tag also claims this photo's detected animals of the pet's kind, which is what teaches the matcher its look.
  if ((await claimAnimalsForPet(photoId, personId)) > 0) await enqueueAnimalMatchAllOpen();
  return true;
}

/**
 * Take somebody off a photograph (see untagPerson): their hand tags go, and a face the album found is turned back
 * into an unnamed one that counts against them. False when there is no such item.
 */
export async function untagPersonOnPhoto(user: Tagger, photoId: string, personId: string): Promise<boolean> {
  // Tagging is done on an item's own page, so it follows the item: its uploader, and admins.
  const owner = await db.photo.findUnique({ where: { id: photoId }, select: { uploaderId: true } });
  if (!owner) return false;
  if (!canEditMedia(user, owner)) throw new TagRefusal(NOT_YOURS, 403);
  await db.face.deleteMany({ where: { photoId, personId, confidence: 0 } });
  await db.face.updateMany({ where: { photoId, personId, confidence: { gt: 0 } }, data: { personId: null, status: "REJECTED", proposedPersonId: personId, clusterId: null } });
  await releaseAnimalsForPet(photoId, personId);
  await forgetIfNoLongerOn(photoId, personId);
  return true;
}

/**
 * Somebody taken off a photograph was named in what the helper wrote about it because they were on it; the name
 * goes from that one item's machine-written text, unless they are still on it some other way.
 */
export async function forgetIfNoLongerOn(photoId: string, personId: string): Promise<void> {
  const [face, animal] = await Promise.all([
    db.face.findFirst({ where: { photoId, personId, status: "CONFIRMED" }, select: { id: true } }),
    db.animalDetection.findFirst({ where: { photoId, personId, status: "CONFIRMED" }, select: { id: true } }),
  ]);
  if (face || animal) return;
  const person = await db.person.findUnique({ where: { id: personId }, select: { id: true, name: true, formerNames: true } });
  if (person) await forgetOnPhoto(photoId, person);
  else await stampScrubbed([photoId]);
}
