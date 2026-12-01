import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { canEditContainer } from "@/lib/auth/ownership";
import { apiMember, arrangeFailed, jsonBody, slugSchema } from "@/lib/arrange/app";
import { mismatchesForTrip } from "@/lib/trips/mismatch-facts";
import { sayOnTrip } from "@/lib/trips/mismatch";
import { keepOnTrip, moveMismatch, previewMismatchMove, undoMismatchMove } from "@/lib/trips/mismatch-move";

export const dynamic = "force-dynamic";

/**
 * The app's side of the trip page's "Are these on the right trip?" (see lib/trips/mismatch): GET lists what looks
 * like another trip's, as the same sentences, and only to whoever arranges the trip (anybody else is told nothing);
 * POST answers one of them, exactly as the website's buttons do (lib/trips/mismatch-move).
 */
export async function GET(request: Request) {
  const user = await apiMember(request);
  if (user instanceof Response) return user;
  const slug = slugSchema.safeParse(new URL(request.url).searchParams.get("slug"));
  if (!slug.success) return Response.json({ error: "Say which trip." }, { status: 400 });
  const trip = await db.trip.findUnique({ where: { slug: slug.data, deletingAt: null }, select: { id: true, createdById: true } });
  if (!trip) return Response.json({ error: "Trip not found" }, { status: 404 });
  if (!canEditContainer(user, trip)) return Response.json({ notes: [] });
  const notes = (await mismatchesForTrip(trip.id)).map((s) => ({ key: s.key, text: sayOnTrip(s), likely: s.likely && { id: s.likely.id, title: s.likely.title } }));
  return Response.json({ notes });
}

const id = z.string().min(1).max(100);
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("preview"), slug: slugSchema, key: z.string().min(1).max(80), tripId: id.nullable() }),
  z.object({ action: z.literal("move"), slug: slugSchema, key: z.string().min(1).max(80), tripId: id.nullable() }),
  z.object({ action: z.literal("keep"), slug: slugSchema, key: z.string().min(1).max(80) }),
  z.object({ action: z.literal("undo"), undo: id }),
]);

/**
 * `preview`: the sentences to confirm first (`lines`). `move`: moves them to `tripId` (null for no trip) and answers
 * what went (`moved`, `activities`, `routes`), what stayed and why (`notes`), and `undo`, a token for taking it back
 * within the hour. `keep`: they belong here, and are not asked about again. `undo`: puts a move back (`back`).
 */
export async function POST(request: Request) {
  const user = await apiMember(request);
  if (user instanceof Response) return user;
  const parsed = schema.safeParse(await jsonBody(request));
  if (!parsed.success) return Response.json({ error: "Say what to do with them." }, { status: 400 });
  const ask = parsed.data;
  try {
    switch (ask.action) {
      case "preview":
        return Response.json({ lines: await previewMismatchMove(user, ask.slug, ask.key, ask.tripId) });
      case "move": {
        const r = await moveMismatch(user, ask.slug, ask.key, ask.tripId);
        revalidatePath("/", "layout");
        return Response.json(r);
      }
      case "keep":
        await keepOnTrip(user, ask.slug, ask.key);
        revalidatePath(`/trips/${ask.slug}`);
        return Response.json({ ok: true });
      case "undo": {
        const r = await undoMismatchMove(user, ask.undo);
        if (!r) return Response.json({ error: "That can no longer be undone." }, { status: 410 });
        revalidatePath("/", "layout");
        return Response.json({ back: r.back });
      }
    }
  } catch (err) {
    return arrangeFailed(err);
  }
}
