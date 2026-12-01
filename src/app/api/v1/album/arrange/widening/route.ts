import { z } from "zod";
import { db } from "@/lib/db";
import { apiMember, jsonBody, kindSchema, slugSchema } from "@/lib/arrange/app";
import { MOST_AT_ONCE } from "@/lib/arrange/common";
import { wideningIntoCollection, wideningOntoTrip } from "@/lib/arrange/preview";
import { mismatchOnMove } from "@/lib/trips/mismatch-facts";

export const dynamic = "force-dynamic";

const schema = z.object({ kind: kindSchema, slug: slugSchema, photoIds: z.array(z.string().min(1).max(100)).min(1).max(MOST_AT_ONCE) });

/**
 * What putting these photos on a trip or in a collection would show to more people than can see them now, as the
 * sentences the website asks a member to confirm first (`warnings`, empty when nothing becomes more visible), and
 * for a trip, whether the batch looks like it is from another trip (`mismatch`, empty when it does not).
 */
export async function POST(request: Request) {
  const user = await apiMember(request);
  if (user instanceof Response) return user;
  const parsed = schema.safeParse(await jsonBody(request));
  if (!parsed.success) return Response.json({ error: "Choose some photos." }, { status: 400 });
  const { kind, slug, photoIds } = parsed.data;
  if (kind === "trip") {
    const trip = await db.trip.findUnique({ where: { slug, deletingAt: null }, select: { id: true } });
    if (!trip) return Response.json({ error: "Trip not found" }, { status: 404 });
    // A batch that looks like another trip's is said apart (`mismatch`; see lib/trips/mismatch), so an older app,
    // which shows `warnings` under "More people will see these", is not told the wrong thing.
    return Response.json({ warnings: await wideningOntoTrip(photoIds, trip.id), mismatch: await mismatchOnMove(photoIds, trip.id) });
  }
  const collection = await db.collection.findUnique({ where: { slug }, select: { id: true } });
  if (!collection) return Response.json({ error: "Collection not found" }, { status: 404 });
  return Response.json({ warnings: await wideningIntoCollection(photoIds, collection.id) });
}
