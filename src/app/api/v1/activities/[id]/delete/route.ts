import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { getApiViewer } from "@/lib/auth/viewer";
import { canEditContainer, NOT_YOUR_CONTAINER } from "@/lib/auth/ownership";
import { deleteActivityOnTrip } from "@/lib/activities/manage";

export const dynamic = "force-dynamic";

/**
 * Deletes an activity from the app, as the website's Delete button does: its photos stay on the trip and go to
 * whatever else covers their time, and its track goes too only when `deleteTrack` says so. Only whoever made the
 * trip (or an admin) may.
 */
export async function POST(request: Request, { params }: RouteContext<"/api/v1/activities/[id]/delete">) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const activity = await db.activity.findFirst({ where: { id, trip: { deletingAt: null } }, select: { trip: { select: { id: true, slug: true, timezone: true, createdById: true } } } });
  if (!activity) return Response.json({ error: "That activity is not in the album." }, { status: 404 });
  const { trip } = activity;
  if (!canEditContainer(viewer.user, trip)) return Response.json({ error: NOT_YOUR_CONTAINER }, { status: 403 });
  const body = (await request.json().catch(() => null)) as { deleteTrack?: unknown } | null;
  if (!(await deleteActivityOnTrip(trip, id, body?.deleteTrack === true))) return Response.json({ error: "That activity is not in the album." }, { status: 404 });
  revalidatePath(`/trips/${trip.slug}`, "layout");
  return Response.json({ deleted: true });
}
