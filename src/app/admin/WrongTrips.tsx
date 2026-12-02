import Link from "next/link";
import { wrongTripSummary } from "@/lib/trips/mismatch-summary";

/**
 * Trips with days that look like another trip's (lib/trips/mismatch): each is asked about on its trip's page. Read
 * through a short cache and shown inside its own Suspense boundary, so the rest of the Admin page never waits for it.
 */
export async function WrongTrips() {
  const wrongTrips = await wrongTripSummary();
  if (wrongTrips.length === 0) return <p className="text-sm text-muted" data-testid="wrong-trip-summary">None. When a day on a trip looks like it is from another trip, it shows here and on that trip&apos;s page.</p>;
  return (
    <>
      <p className="text-sm text-muted mb-3" data-testid="wrong-trip-summary">
        {wrongTrips.length === 1 ? "1 trip has" : `${wrongTrips.length} trips have`} photos that look like they are from another trip. Open the trip to move them, or to say they belong there.
      </p>
      <ul className="text-sm space-y-1">
        {wrongTrips.map((t) => (
          <li key={t.slug}>
            <Link href={`/trips/${t.slug}#wrong-trip`} className="font-medium text-primary hover:underline">{t.title}</Link>
            {`: ${t.items} photo${t.items === 1 ? "" : "s"}${t.groups > 1 ? ` on ${t.groups} days` : ""}`}
          </li>
        ))}
      </ul>
    </>
  );
}
