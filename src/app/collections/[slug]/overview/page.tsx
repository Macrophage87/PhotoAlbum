import Link from "next/link";
import { loadViewableCollection } from "@/lib/collections/access";
import { defaultCollectionOrder, listCollectionItems } from "@/lib/collections/queries";
import { PhotoGrid } from "@/components/photos/PhotoGrid";
import { takenYearSpan, toGridPhoto } from "@/components/photos/toGrid";
import { ButtonLink, Card } from "@/components/ui";
import { CollectionUploader } from "@/components/collections/CollectionUploader";
import { env } from "@/lib/env";
import { annotationGates } from "@/lib/annotation/eligibility";
import { uploadByteLimits } from "@/lib/media/upload-limits";
import { placesForViewer } from "@/lib/privacy/places";

export const metadata = { title: "Overview" };

export default async function CollectionOverviewPage({ params }: PageProps<"/collections/[slug]/overview">) {
  const { slug } = await params;
  const { viewer, collection, editable } = await loadViewableCollection(slug);
  const [items, gates] = await Promise.all([listCollectionItems(collection.id, { viewerId: viewer.kind === "user" ? viewer.user.id : null, order: defaultCollectionOrder(collection, editable) }), editable ? annotationGates() : Promise.resolve(null)]);
  const upload = editable ? <CollectionUploader collectionId={collection.id} slug={slug} maxClipSeconds={env().MAX_CLIP_SECONDS} maxBytes={uploadByteLimits()} annotationActive={Boolean(gates?.active)} /> : null;
  // Anybody outside the family is not told where a photograph inside a private place was taken (lib/privacy).
  const ready = await placesForViewer(items.filter((i) => i.status === "READY"), editable);
  const span = takenYearSpan(ready);
  const stats: [string, string][] = [
    ["Photos", String(ready.length)],
    ...(span ? ([["Years", span]] as [string, string][]) : []),
  ];
  return (
    <div className="space-y-8">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {stats.map(([k, v]) => (
          <Card key={k} className="p-4">
            <div className="text-2xl font-semibold font-display">{v}</div>
            <div className="text-sm text-muted">{k}</div>
          </Card>
        ))}
      </div>
      <section>
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-display text-xl font-semibold">Photos</h2>
          <div className="flex gap-2">
            {editable && <ButtonLink href={`/collections/${slug}/add`} size="sm">Add existing photos</ButtonLink>}
            <Link href={`/collections/${slug}/photos`} className="text-sm text-primary underline-offset-2 hover:underline self-center">All photos →</Link>
          </div>
        </div>
        {/* Uploading here, not a trip away on the upload page: the button opens the uploader in place. */}
        {editable && ready.length > 0 && <div className="mb-3">{upload}</div>}
        {editable && ready.length === 0 ? (
          <Card className="p-5 space-y-2">
            <p className="font-medium">Nothing here yet.</p>
            <p className="text-sm text-muted">Pick photos that are already in the album, upload new ones, or open any photo and check this collection.</p>
            <div className="flex flex-wrap gap-2 pt-1"><ButtonLink href={`/collections/${slug}/add`} size="sm">Add existing photos</ButtonLink>{upload}</div>
          </Card>
        ) : (
          <PhotoGrid photos={ready.slice(0, 12).map((p) => toGridPhoto(p, null, viewer.user))} emptyMessage="Nothing here yet." />
        )}
      </section>
    </div>
  );
}
