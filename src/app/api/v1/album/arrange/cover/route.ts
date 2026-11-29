import { revalidatePath } from "next/cache";
import { z } from "zod";
import { apiMember, arrangeFailed, jsonBody, kindSchema, readArrangement, slugSchema } from "@/lib/arrange/app";
import { editableTrip, setTripCover } from "@/lib/arrange/trip";
import { editableCollection, setCollectionCoverPhoto } from "@/lib/arrange/collection";
import { collectionCoverCandidates, tripCoverCandidates } from "@/lib/covers/candidates";
import { photoUrl } from "@/lib/photos/urls";
import { readableTitle } from "@/lib/photos/readable-text";

export const dynamic = "force-dynamic";

const schema = z.object({ kind: kindSchema, slug: slugSchema, photoId: z.string().min(1).max(100).nullable() });

/**
 * The photographs a trip or a collection can be fronted by, a page at a time (`?kind=trip&slug=coast&after=<next>`):
 * its own finished ones, in the order it is read in, as the website's cover page offers them.
 */
export async function GET(request: Request) {
  const user = await apiMember(request);
  if (user instanceof Response) return user;
  const q = new URL(request.url).searchParams;
  const kind = kindSchema.safeParse(q.get("kind"));
  const slug = slugSchema.safeParse(q.get("slug"));
  if (!kind.success || !slug.success) return Response.json({ error: "Say which trip or collection." }, { status: 400 });
  const after = q.get("after") || null;
  try {
    const page = kind.data === "trip"
      ? await tripCoverCandidates((await editableTrip(user, slug.data)).id, after)
      : await collectionCoverCandidates((await editableCollection(user, slug.data)).id, after);
    return Response.json({
      photos: page.photos.map((p) => ({ id: p.id, thumb: photoUrl(p, "thumb"), title: p.caption?.trim() || readableTitle(p, true) || p.originalName })),
      next: page.nextCursor,
      total: page.total,
    });
  } catch (err) {
    return arrangeFailed(err);
  }
}

/** Chooses the cover (`photoId`), or forgets the choice (`null`) so the album picks one itself. Answers its settings. */
export async function POST(request: Request) {
  const user = await apiMember(request);
  if (user instanceof Response) return user;
  const parsed = schema.safeParse(await jsonBody(request));
  if (!parsed.success) return Response.json({ error: "Choose a photo." }, { status: 400 });
  const { kind, slug, photoId } = parsed.data;
  try {
    if (kind === "trip") await setTripCover(await editableTrip(user, slug), photoId);
    else await setCollectionCoverPhoto(await editableCollection(user, slug), photoId);
    revalidatePath(`/${kind === "trip" ? "trips" : "collections"}/${slug}`, "layout");
    revalidatePath("/");
    return Response.json(await readArrangement(user, kind, slug));
  } catch (err) {
    return arrangeFailed(err);
  }
}
