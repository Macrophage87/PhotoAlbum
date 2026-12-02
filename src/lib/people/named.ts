import { db } from "@/lib/db";

/** The people and pets named on a photograph, once each, as the photo page and the app's "Who's in it" name them. */
export async function namedOnPhoto(photoId: string): Promise<{ id: string; name: string }[]> {
  // A confirmed face or tag that is somebody; a forget still waiting for the album's key has already begun taking them off.
  const faces = await db.face.findMany({ where: { photoId, status: "CONFIRMED", personId: { not: null }, person: { forgetPendingAt: null } }, orderBy: { confidence: "desc" }, select: { person: { select: { id: true, name: true } } } });
  const seen = new Map<string, { id: string; name: string }>();
  for (const f of faces) if (f.person && !seen.has(f.person.id)) seen.set(f.person.id, f.person);
  return [...seen.values()];
}
