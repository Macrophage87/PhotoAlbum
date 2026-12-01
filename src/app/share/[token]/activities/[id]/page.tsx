import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { getSharedTrip } from "@/lib/share/queries";
import { photoCardSelect } from "@/lib/photos/queries";
import { ActivityDetail } from "@/components/activities/ActivityDetail";
import { NOT_TRASHED } from "@/lib/photos/trash";
import { activitiesForViewer, placesForViewer } from "@/lib/privacy/places";

export default async function SharedActivityPage({ params }: PageProps<"/share/[token]/activities/[id]">) {
  const { token, id } = await params;
  const trip = await getSharedTrip(token);
  if (!trip) notFound();
  const found = await db.activity.findFirst({ where: { id, tripId: trip.id }, include: { track: { select: { id: true, simplified: true, stats: true } }, participants: { select: { id: true } } } });
  if (!found) notFound();
  // Read as its visitors read it: no health figures, no route ends, nothing placed inside a private place.
  const [activity] = await activitiesForViewer([found], false);
  const photos = await placesForViewer(await db.photo.findMany({ where: { activityId: activity.id, ...NOT_TRASHED }, orderBy: [{ takenAt: "asc" }], select: photoCardSelect }), false);
  return <ActivityDetail trip={trip} activity={activity} photos={photos} editable={false} />;
}
