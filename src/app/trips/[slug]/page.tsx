import { db } from "@/lib/db";
import { loadViewableTrip } from "@/lib/trips/access";
import { tripTimeline } from "@/lib/timeline/queries";
import { uploaderLabel } from "@/components/photos/toGrid";
import { describeCount, parseGalleryFilter } from "@/lib/photos/filters";
import { GalleryFilters } from "@/components/photos/GalleryFilters";
import { Timeline } from "@/components/timeline/Timeline";
import { ButtonLink } from "@/components/ui";
import { SelectionProvider } from "@/components/photos/selection";
import { peopleInPhotos } from "@/lib/people/in-photos";
import { timelineOrderFor } from "@/lib/timeline/order-choice";
import { OrderToggle } from "@/components/timeline/OrderToggle";
import { dayWindow } from "@/lib/timeline/day-window";
import { mismatchesForTrip } from "@/lib/trips/mismatch-facts";
import { sayOnTrip } from "@/lib/trips/mismatch";
import { WrongTripNotes } from "@/components/trips/WrongTripNotes";

/**
 * What a trip opens on: the days it was, in order.
 *
 * A family album is remembered as a sequence of days rather than as a grid of files, so the timeline is the trip
 * itself and everything else is a way of looking at it differently. Asking it a question narrows it where it
 * stands, which keeps each answer among the dates around it.
 */
export default async function TripTimelinePage({ params, searchParams }: PageProps<"/trips/[slug]">) {
  const { slug } = await params;
  const sp = await searchParams;
  const { trip, editable, owns } = await loadViewableTrip(slug);
  // Who uploaded what is members-only, so an anonymous visitor never sees the member list nor narrows by it.
  const filter = parseGalleryFilter(sp, { member: editable, inTrip: true });
  // A trip reads from its first morning unless this person has asked for the latest day first.
  const order = await timelineOrderFor(sp, "oldest");
  const [{ groups, matched, total, active }, activities, members, people] = await Promise.all([
    tripTimeline(trip.id, trip.timezone, filter),
    db.activity.findMany({ where: { tripId: trip.id }, orderBy: { startTime: "asc" }, select: { id: true, title: true } }),
    editable ? db.user.findMany({ where: { photos: { some: { tripId: trip.id } } }, orderBy: { name: "asc" }, select: { id: true, name: true, email: true } }) : Promise.resolve([]),
    editable ? peopleInPhotos({ tripId: trip.id }) : Promise.resolve([]),
  ]);
  // A day that looks like another trip's is asked about only to whoever arranges this trip: never to a visitor, and
  // not to a member who could not move it anyway.
  const wrongTrip = owns ? (await mismatchesForTrip(trip.id)).map((s) => ({ key: s.key, text: sayOnTrip(s), likely: s.likely && { id: s.likely.id, title: s.likely.title } })) : [];
  // A very big trip is shown a stretch of days at a time (see `dayWindow`); any other is whole, as before.
  const stretch = dayWindow(groups, order, sp.from);
  const stretchHref = (from: string) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) if (k !== "from") for (const one of Array.isArray(v) ? v : v === undefined ? [] : [v]) q.append(k, one);
    q.set("from", from);
    return `/trips/${slug}?${q.toString()}`;
  };
  const timeline = (
    <div className="space-y-4">
      {owns && <WrongTripNotes slug={slug} notes={wrongTrip} />}
      {editable && (
        <div className="flex flex-wrap items-center gap-2">
          <ButtonLink href={`/upload?trip=${trip.slug}`} size="sm">Upload photos</ButtonLink>
          <ButtonLink href={`/trips/${slug}/add`} size="sm" variant="secondary">Add existing photos</ButtonLink>
        </div>
      )}
      <GalleryFilters
        filter={filter}
        action={`/trips/${slug}`}
        members={editable ? members.map((m) => ({ id: m.id, label: uploaderLabel(m.name, m.email) })) : undefined}
        people={editable ? people : undefined}
        activities={activities.map((a) => ({ id: a.id, label: a.title }))}
        placeholder="Search this trip"
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted" data-testid="timeline-count">{active ? describeCount(matched, total, true) : `${total} photo${total === 1 ? "" : "s"}`}</p>
        <OrderToggle order={order} />
      </div>
      {active && matched === 0 ? (
        <p className="text-muted text-sm" data-testid="no-matches">Nothing here matches that. Try fewer words, or clear the search.</p>
      ) : (
        <>
          {stretch.days !== stretch.last - stretch.first + 1 && (
            <div className="flex flex-wrap items-center gap-3" data-testid="day-stretch">
              <p className="text-sm">Showing days {stretch.first} to {stretch.last} of {stretch.days}.</p>
              {stretch.previous && <ButtonLink href={stretchHref(stretch.previous)} size="sm" variant="secondary">{order === "newest" ? "Show later days" : "Show earlier days"}</ButtonLink>}
            </div>
          )}
          <Timeline groups={stretch.groups} tripSlug={slug} timezone={trip.timezone} member={editable} order={order} />
          {stretch.next && <ButtonLink href={stretchHref(stretch.next)} variant="secondary">{order === "newest" ? "Show earlier days" : "Show the next days"}</ButtonLink>}
        </>
      )}
    </div>
  );
  // Members get the selection bar here: a wrong date is usually spotted on the timeline, and this is where a whole
  // day of them can be picked up and corrected at once.
  return editable ? <SelectionProvider>{timeline}</SelectionProvider> : timeline;
}
