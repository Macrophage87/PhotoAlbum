import Link from "next/link";
import { getViewer } from "@/lib/auth/viewer";
import { ContainerSearch } from "@/components/containers/ContainerSearch";
import { favouritesFor } from "@/lib/favourites/queries";
import { countVisibleTrips, coverFor, listVisibleTrips } from "@/lib/trips/queries";
import { SORT_COOKIES, tripSortChoice } from "@/lib/sort-choice";
import { SortToggle } from "@/components/ui/SortToggle";
import { collectionCoverFor, countVisibleCollections, listVisibleCollections } from "@/lib/collections/queries";
import { CollectionCard } from "@/components/collections/CollectionCard";
import { AppShell, Container } from "@/components/layout/AppShell";
import { TripCard } from "@/components/trips/TripCard";
import { ButtonLink } from "@/components/ui";
import { withReadableDescription } from "@/lib/photos/readable-text";
import { OnThisDay } from "@/components/home/OnThisDay";

/** How many cards a page of the front page holds. Enough to browse, few enough that a long history still loads. */
const PAGE = 24;

export default async function HomePage({ searchParams }: PageProps<"/">) {
  const viewer = await getViewer();
  const sp = await searchParams;
  const q = typeof sp.q === "string" && sp.q.trim() ? sp.q.trim().slice(0, 100) : null;
  const page = Math.max(1, Number(typeof sp.page === "string" ? sp.page : 1) || 1);
  const skip = (page - 1) * PAGE;
  // Favourites first for a member unless they have asked for the trips by date; a visitor gets the dates only.
  const sort = await tripSortChoice(sp, viewer.kind === "user");
  const [trips, collections, tripCount, collectionCount] = await Promise.all([
    listVisibleTrips(viewer, { q, take: PAGE, skip, order: sort }),
    listVisibleCollections(viewer, { q, take: PAGE, skip }),
    countVisibleTrips(viewer, q),
    countVisibleCollections(viewer, q),
  ]);
  const [covers, collectionCovers, tripFavourites, collectionFavourites] = await Promise.all([
    Promise.all(trips.map((t) => coverFor(t))),
    Promise.all(collections.map((c) => collectionCoverFor(c))),
    favouritesFor("trip", trips.map((t) => t.id), viewer),
    favouritesFor("collection", collections.map((c) => c.id), viewer),
  ]);
  const member = viewer.kind === "user";
  const pages = Math.max(Math.ceil(tripCount / PAGE), Math.ceil(collectionCount / PAGE));
  const href = (n: number) => `/?${new URLSearchParams({ ...(q ? { q } : {}), ...(sp.order ? { order: sort } : {}), ...(n > 1 ? { page: String(n) } : {}) }).toString()}`;

  return (
    <AppShell viewer={viewer}>
      <Container className="py-10">
        {sp.notice === "admins-only" && member && (
          <p className="mb-6 rounded-theme border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="status" data-testid="admins-only">
            Only admins can open that page. Ask an admin of the album if you need something there.
          </p>
        )}
        {sp.notice === "signed-out" && !member && (
          <p className="mb-6 rounded-theme border border-border bg-surface-alt p-3" role="status" data-testid="signed-out">
            You are signed out on this phone or computer. To get back in, press Sign in and we will email you a link.
          </p>
        )}
        {/* Only on the front page itself: a search or a later page is somebody looking for something else. */}
        {!q && page === 1 && <OnThisDay />}
        <div className="flex items-end justify-between gap-4 mb-6">
          <div>
            <h1 className="font-display text-3xl font-semibold">Trips</h1>
            <p className="text-muted mt-1">{q ? `${tripCount} trip${tripCount === 1 ? "" : "s"} matching “${q}”.` : member ? "Everywhere we've been together." : "Public trips from our family album."}</p>
          </div>
          {member && (
            <div className="flex flex-wrap justify-end gap-2">
              {/* What most people came to do first; a new trip is the rarer job. */}
              <ButtonLink href="/upload">Add photos</ButtonLink>
              <ButtonLink href="/trips/new" variant="secondary">New trip</ButtonLink>
            </div>
          )}
        </div>
        <div className="mb-6 space-y-3">
          <ContainerSearch initial={q ?? ""} />
          {q && (
            // This box only matches the names of trips and collections: a photo word belongs in the photo search.
            <p data-testid="search-photos-instead">
              {tripCount === 0 ? "No trip is called that. " : "Looking for a photo? "}
              <Link href={`/search?q=${encodeURIComponent(q)}`} className="text-primary underline underline-offset-2">
                Search the photos for “{q}”
              </Link>
            </p>
          )}
          {tripCount > 1 && (
            <SortToggle
              value={sort}
              options={[...(member ? [{ value: "favorites" as const, label: "Favorites first" }] : []), { value: "newest", label: "Newest first" }, { value: "oldest", label: "Oldest first" }]}
              cookie={SORT_COOKIES.trips}
              label="How the trips are ordered"
              testId="trips-order"
            />
          )}
        </div>
        {trips.length === 0 ? (
          <p className="text-muted">{q ? `No trip has “${q}” in its name.` : member ? "No trips yet. Create the first one." : "Nothing public yet. Family members can sign in to see everything."}</p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {trips.map((t, i) => (
              <TripCard key={t.id} trip={t} cover={covers[i]} showVisibility={member} favourite={member ? tripFavourites.get(t.id) : null} />
            ))}
          </div>
        )}
        {(member || collections.length > 0) && (
          <section className="mt-14">
            <div className="flex items-end justify-between gap-4 mb-6">
              <div>
                <h2 className="font-display text-3xl font-semibold">Collections</h2>
                <p className="text-muted mt-1">{member ? "Photos gathered by theme, from any trip or none." : "Public collections from our family album."}</p>
              </div>
              {member && <ButtonLink href="/collections/new" variant="secondary">New collection</ButtonLink>}
            </div>
            {collections.length === 0 ? (
              <p className="text-muted">{q ? "No collections match that." : "No collections yet. Make one for a person, a place, a year, or the dog."}</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                {collections.map((c, i) => (
                  <CollectionCard key={c.id} collection={withReadableDescription(c, member)} cover={collectionCovers[i]} showVisibility={member} favourite={member ? collectionFavourites.get(c.id) : null} />
                ))}
              </div>
            )}
          </section>
        )}
        {pages > 1 && (
          <nav className="mt-10 flex flex-wrap items-center gap-2 text-sm" aria-label="More pages">
            {page > 1 && <Link href={href(page - 1)} className="text-primary hover:underline">← {sort === "oldest" ? "Earlier" : "Newer"}</Link>}
            <span className="text-muted">Page {page} of {pages}</span>
            {page < pages && <Link href={href(page + 1)} className="text-primary hover:underline">{sort === "oldest" ? "Later" : "Older"} →</Link>}
          </nav>
        )}
      </Container>
    </AppShell>
  );
}
