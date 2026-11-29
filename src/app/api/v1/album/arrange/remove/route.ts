import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { apiMember, arrangeFailed, jsonBody, kindSchema, slugSchema } from "@/lib/arrange/app";
import { MOST_AT_ONCE } from "@/lib/arrange/common";
import { removePhotosFromTrip } from "@/lib/arrange/trip";
import { removePhotosFromCollection } from "@/lib/arrange/collection";

export const dynamic = "force-dynamic";

const schema = z.object({ kind: kindSchema, slug: slugSchema, photoIds: z.array(z.string().min(1).max(100)).min(1).max(MOST_AT_ONCE) });

/**
 * Takes photos off a trip or out of a collection; they stay in the album. Whoever made it (or an admin) may take out
 * anything; anybody else only what they added themselves, and the rest are counted as not theirs.
 */
export async function POST(request: Request) {
  const user = await apiMember(request);
  if (user instanceof Response) return user;
  const parsed = schema.safeParse(await jsonBody(request));
  if (!parsed.success) return Response.json({ error: "Choose some photos to take out." }, { status: 400 });
  const { kind, slug, photoIds } = parsed.data;
  try {
    if (kind === "trip") {
      const r = await removePhotosFromTrip(user, slug, photoIds);
      if (r.removed || r.notYours < photoIds.length) revalidatePath(`/trips/${slug}`, "layout");
      revalidatePath("/", "layout");
      return Response.json(r);
    }
    const collection = await db.collection.findUnique({ where: { slug }, select: { id: true } });
    if (!collection) return Response.json({ error: "Collection not found" }, { status: 404 });
    const { removed, notYours } = await removePhotosFromCollection(user, collection.id, photoIds);
    revalidatePath(`/collections/${slug}`, "layout");
    revalidatePath("/", "layout");
    return Response.json({ removed, notYours });
  } catch (err) {
    return arrangeFailed(err);
  }
}
