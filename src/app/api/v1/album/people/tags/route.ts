import { z } from "zod";
import { revalidatePath } from "next/cache";
import { getApiViewer } from "@/lib/auth/viewer";
import { db } from "@/lib/db";
import { appPhotoTags } from "@/lib/app-api/people";
import { TagRefusal, tagPersonOnPhoto, tagPetOnPhoto, untagPersonOnPhoto } from "@/lib/people/tagging";

export const dynamic = "force-dynamic";

const changeSchema = z.discriminatedUnion("action", [
  // Somebody already in the album (`personId`) or somebody new (`name`), and where they are in the picture (`box`:
  // left, top, width, height, each a fraction of the picture). A pet is tagged on the whole picture, as on the website.
  z.object({ action: z.literal("add"), photoId: z.string().min(1).max(100), personId: z.string().min(1).max(100).nullish(), name: z.string().max(200).nullish(), box: z.array(z.number()).nullish() }),
  z.object({ action: z.literal("remove"), photoId: z.string().min(1).max(100), personId: z.string().min(1).max(100) }),
]);

const NO_ITEM = { error: "That photo is not in the album any more." };

/** Who is on a photo, and who this member may add to it: `?photo=<id>`. */
export async function GET(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const photoId = new URL(request.url).searchParams.get("photo");
  if (!photoId) return Response.json({ error: "Say which photo." }, { status: 400 });
  const tags = await appPhotoTags(viewer, photoId);
  return tags ? Response.json(tags) : Response.json(NO_ITEM, { status: 404 });
}

/**
 * Adds somebody to a photo, or takes them off it, by the website's rules (lib/people/tagging): only its uploader or
 * an admin, never somebody who asked to be forgotten. Answers as GET does, with the photo as it is now.
 */
export async function POST(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = changeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "That change could not be read." }, { status: 400 });
  const change = parsed.data;
  // Only what the photo page shows may be changed from here: an item this member can see at all.
  if (!(await appPhotoTags(viewer, change.photoId))) return Response.json(NO_ITEM, { status: 404 });
  try {
    if (change.action === "remove") {
      await untagPersonOnPhoto(viewer.user, change.photoId, change.personId);
    } else {
      const known = change.personId ? await db.person.findUnique({ where: { id: change.personId }, select: { kind: true } }) : null;
      if (change.personId && !known) return Response.json({ error: "That person is no longer in the album." }, { status: 404 });
      if (known?.kind === "PET") await tagPetOnPhoto(viewer.user, change.photoId, change.personId!);
      else if (!change.box) return Response.json({ error: "Tap where they are in the picture first." }, { status: 400 });
      else await tagPersonOnPhoto(viewer.user, change.photoId, { personId: change.personId, name: change.personId ? null : change.name, box: change.box });
    }
  } catch (err) {
    if (err instanceof TagRefusal) return Response.json({ error: err.message }, { status: err.status });
    if (err instanceof z.ZodError) return Response.json({ error: "Give a name of up to 80 letters, and tap inside the picture." }, { status: 400 });
    throw err;
  }
  // As the website's own tagging does, so its photo page and People pages show the change at once.
  revalidatePath(`/photos/${change.photoId}`);
  revalidatePath("/people", "layout");
  return Response.json(await appPhotoTags(viewer, change.photoId));
}
