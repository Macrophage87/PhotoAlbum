import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { getApiViewer } from "@/lib/auth/viewer";
import { canEditContainer, NOT_YOUR_CONTAINER } from "@/lib/auth/ownership";
import { activityInputSchema } from "@/lib/activities/validation";
import { updateActivityOnTrip } from "@/lib/activities/manage";
import { appActivity } from "@/lib/app-api/activity";
import { fieldErrors } from "@/lib/trips/validation";

export const dynamic = "force-dynamic";

/** Who was on it, as the app sends it: a list of members' ids, or nothing to leave the list as it was. */
const thereSchema = z.array(z.string().min(1).max(100)).max(500).nullish();

/** One of a trip's activities for the app's activity page: its figures, description, photos and route. */
export async function GET(request: Request, { params }: RouteContext<"/api/v1/activities/[id]">) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const found = await appActivity(viewer.user, id);
  if (!found) return Response.json({ error: "That activity is not in the album." }, { status: 404 });
  return Response.json(found, { headers: { "Cache-Control": "private, no-store" } });
}

/**
 * Changes an activity's title, kind, times, description and who was on it, as the website's edit form does, and
 * answers as GET does. Its times are the clock's on the trip ("2025-08-12T15:04"). Only whoever made the trip (or an
 * admin) arranges its activities.
 */
export async function POST(request: Request, { params }: RouteContext<"/api/v1/activities/[id]">) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const activity = await db.activity.findFirst({ where: { id, trip: { deletingAt: null } }, select: { trip: { select: { id: true, slug: true, timezone: true, createdById: true } } } });
  if (!activity) return Response.json({ error: "That activity is not in the album." }, { status: 404 });
  const { trip } = activity;
  if (!canEditContainer(viewer.user, trip)) return Response.json({ error: NOT_YOUR_CONTAINER }, { status: 403 });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return Response.json({ error: "That change could not be read." }, { status: 400 });
  const parsed = activityInputSchema.safeParse({ title: body.title, type: body.type, start: body.start, end: body.end, description: body.description ?? undefined });
  if (!parsed.success) return Response.json({ error: Object.values(fieldErrors(parsed.error))[0] ?? "That change could not be saved." }, { status: 400 });
  const named = thereSchema.safeParse(body.participants);
  if (!named.success) return Response.json({ error: "Who was there could not be read." }, { status: 400 });
  // Only people who can still sign in, as the website's list of them offers; anything else is not somebody to name.
  const there = named.data ? (await db.user.findMany({ where: { id: { in: [...new Set(named.data)] }, removingAt: null }, select: { id: true } })).map((u) => u.id) : null;
  if (!(await updateActivityOnTrip(trip, id, parsed.data, there))) return Response.json({ error: "That activity is not in the album." }, { status: 404 });
  revalidatePath(`/trips/${trip.slug}`, "layout");
  return Response.json(await appActivity(viewer.user, id));
}
