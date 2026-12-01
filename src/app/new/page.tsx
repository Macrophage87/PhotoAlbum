import Link from "next/link";
import { getViewer, requireUser } from "@/lib/auth/viewer";
import { AppShell, Container } from "@/components/layout/AppShell";
import { PhotoGrid } from "@/components/photos/PhotoGrid";
import { toGridPhoto } from "@/components/photos/toGrid";
import { parseRecentSpan, recentlyAdded, RECENT_SPANS } from "@/lib/photos/recent";

export const metadata = { title: "New this week", robots: { index: false, follow: false } };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Members only: what the family added lately, trip by trip, with the photos on no trip as a group of their own.
 * The weekly email's button opens this page, so whatever the email counted can be found here.
 */
export default async function NewThisWeekPage({ searchParams }: PageProps<"/new">) {
  const sp = await searchParams;
  const days = parseRecentSpan(sp.days);
  await requireUser(days === 7 ? "/new" : `/new?days=${days}`);
  const viewer = await getViewer();
  const groups = await recentlyAdded(days);
  const total = groups.reduce((n, g) => n + g.count, 0);
  const heading = days === 7 ? "New this week" : `New in the last ${days} days`;

  return (
    <AppShell viewer={viewer}>
      <Container className="py-8 space-y-8">
        <header className="space-y-2">
          <h1 className="font-display text-3xl font-semibold">{heading}</h1>
          <p className="text-muted">
            {total ? `${total} added by the family, newest first.` : "Nothing new has been added in this time."}{" "}
            {RECENT_SPANS.filter((d) => d !== days).map((d) => (
              <Link key={d} href={d === 7 ? "/new" : `/new?days=${d}`} className="text-primary underline underline-offset-2">
                {d === 7 ? "Show only this week" : `Show the last ${d} days`}
              </Link>
            ))}
          </p>
        </header>

        {groups.map((g) => {
          const href = g.trip ? `/trips/${g.trip.slug}` : "/photos";
          const title = g.trip ? g.trip.title : "Photos without a trip";
          return (
            <section key={g.trip?.slug ?? "none"} className="space-y-3" aria-label={title}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-display text-2xl font-semibold">
                  <Link href={href} className="hover:underline underline-offset-2">{title}</Link>
                </h2>
                <span className="text-muted">{plural(g.count, "new item")}</span>
              </div>
              {!g.trip && <p className="text-muted">These matched no trip by their date. They wait here until somebody puts them on one.</p>}
              <PhotoGrid photos={g.photos.map((p) => toGridPhoto(p, null, viewer.user))} />
              {g.count > g.photos.length && (
                <p>
                  <Link href={href} className="text-primary underline underline-offset-2">
                    See all {g.count} on {g.trip ? g.trip.title : "Photos without a trip"}
                  </Link>
                </p>
              )}
            </section>
          );
        })}
      </Container>
    </AppShell>
  );
}
