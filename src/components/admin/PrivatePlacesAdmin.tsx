import { Card, ConfirmSubmitButton } from "@/components/ui";
import { removePrivatePlaceAction } from "@/app/admin/private-places-actions";
import { TRACK_END_TRIM_M } from "@/lib/privacy/visitors";
import { PrivatePlacesForm } from "./PrivatePlacesForm";

type Place = { id: string; label: string; lat: number; lng: number; radiusM: number };

const distance = (m: number) => (m >= 1000 ? `${m / 1000} km` : `${m} m`);

/**
 * The Admin page's "Hide the area around home from visitors": the private places of `lib/privacy`, in plain words.
 * Members are not affected; this is only what people outside the family are sent.
 */
export function PrivatePlacesAdmin({ places }: { places: Place[] }) {
  return (
    <div className="space-y-4">
      <p className="text-muted">
        Walks and rides often start at the front door, and photos are taken in the garden. People outside the family (on a
        public trip or a shared link) are never shown the first and last {TRACK_END_TRIM_M} metres of any route. Add your
        home here and they are also not shown any part of a route, or where any photo was taken, inside the area around it.
        Family members still see everything.
      </p>
      {places.length > 0 && (
        <Card className="divide-y divide-border" data-testid="private-places">
          {places.map((p) => (
            <div key={p.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="font-medium">{p.label}</div>
                <div className="text-sm text-muted">
                  Hidden for {distance(p.radiusM)} around {p.lat.toFixed(4)}, {p.lng.toFixed(4)}
                </div>
              </div>
              <form action={removePrivatePlaceAction}>
                <input type="hidden" name="id" value={p.id} />
                <ConfirmSubmitButton variant="secondary" size="sm" confirmMessage={`Stop hiding the area around "${p.label}" from visitors?`}>
                  Stop hiding
                </ConfirmSubmitButton>
              </form>
            </div>
          ))}
        </Card>
      )}
      <Card className="p-5 max-w-2xl">
        <PrivatePlacesForm />
      </Card>
    </div>
  );
}
