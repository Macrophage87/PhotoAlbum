import { z } from "zod";
import { apiMember, findAddTarget, jsonBody } from "@/lib/arrange/app";
import { MOST_AT_ONCE } from "@/lib/arrange/common";
import { wideningIntoCollection, wideningOntoTrip } from "@/lib/arrange/preview";
import { mismatchOnMove } from "@/lib/trips/mismatch-facts";

export const dynamic = "force-dynamic";

const schema = z.object({ kind: z.unknown(), slug: z.unknown().optional(), id: z.unknown().optional(), photoIds: z.array(z.string().min(1).max(100)).min(1).max(MOST_AT_ONCE) });

/**
 * What putting these photos on a trip, on one of its activities, or in a collection would show to more people than
 * can see them now, as the sentences the website asks a member to confirm first (`warnings`, empty when nothing
 * becomes more visible), and for a trip or an activity, whether the batch looks like it is from another trip
 * (`mismatch`, empty when it does not). An activity is judged by its trip, as the website's activity picker is: that
 * is where the photos go, and who sees them.
 */
export async function POST(request: Request) {
  const user = await apiMember(request);
  if (user instanceof Response) return user;
  const parsed = schema.safeParse(await jsonBody(request));
  if (!parsed.success) return Response.json({ error: "Choose some photos." }, { status: 400 });
  const { kind, slug, id, photoIds } = parsed.data;
  const target = await findAddTarget(kind, slug, id);
  if (target instanceof Response) return target;
  if (target.tripId) {
    // A batch that looks like another trip's is said apart (`mismatch`; see lib/trips/mismatch), so an older app,
    // which shows `warnings` under "More people will see these", is not told the wrong thing.
    return Response.json({ warnings: await wideningOntoTrip(photoIds, target.tripId), mismatch: await mismatchOnMove(photoIds, target.tripId) });
  }
  return Response.json({ warnings: await wideningIntoCollection(photoIds, target.id) });
}
