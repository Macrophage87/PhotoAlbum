import { revalidatePath } from "next/cache";
import { z } from "zod";
import { apiMember, arrangeFailed, jsonBody, slugSchema } from "@/lib/arrange/app";
import { editableCollection, reorderCollectionItems, sortCollectionItemsByDate } from "@/lib/arrange/collection";
import { listCollectionItems } from "@/lib/collections/queries";
import { photoUrl } from "@/lib/photos/urls";
import { photoDay } from "@/lib/time/local-day";

export const dynamic = "force-dynamic";

const schema = z.union([
  z.object({ slug: slugSchema, itemIds: z.array(z.string().min(1).max(100)).max(5000) }),
  z.object({ slug: slugSchema, byDate: z.literal(true) }),
]);

/** A collection's items in its saved order, for putting in order (`?slug=christmas`): whoever made it, or an admin. */
async function savedOrder(collectionId: string) {
  const items = await listCollectionItems(collectionId, { order: "arranged" });
  return items.map((p) => ({
    itemId: p.itemId,
    id: p.id,
    thumb: photoUrl(p, "thumb"),
    day: p.takenAt ? photoDay(p.takenAt, p.tzOffsetMin, p.trip?.timezone ?? "UTC") : null,
    ready: p.status === "READY",
  }));
}

export async function GET(request: Request) {
  const user = await apiMember(request);
  if (user instanceof Response) return user;
  const slug = slugSchema.safeParse(new URL(request.url).searchParams.get("slug"));
  if (!slug.success) return Response.json({ error: "Say which collection." }, { status: 400 });
  try {
    const collection = await editableCollection(user, slug.data);
    return Response.json({ items: await savedOrder(collection.id), arranged: Boolean(collection.arrangedAt) });
  } catch (err) {
    return arrangeFailed(err);
  }
}

/**
 * Keeps an order: the whole list of item ids in the order wanted (`itemIds`), or by the date each was taken
 * (`byDate`), undated last, as the website's Arrange and "Save in date order" do. Answers the order as saved.
 */
export async function POST(request: Request) {
  const user = await apiMember(request);
  if (user instanceof Response) return user;
  const parsed = schema.safeParse(await jsonBody(request));
  if (!parsed.success) return Response.json({ error: "That order could not be read." }, { status: 400 });
  const b = parsed.data;
  try {
    const collection = await editableCollection(user, b.slug);
    if ("byDate" in b) await sortCollectionItemsByDate(collection);
    else await reorderCollectionItems(collection, b.itemIds);
    revalidatePath(`/collections/${b.slug}`, "layout");
    return Response.json({ items: await savedOrder(collection.id), arranged: true });
  } catch (err) {
    return arrangeFailed(err);
  }
}
