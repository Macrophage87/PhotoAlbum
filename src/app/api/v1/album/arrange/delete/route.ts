import { revalidatePath } from "next/cache";
import { z } from "zod";
import { apiMember, arrangeFailed, jsonBody, kindSchema, slugSchema } from "@/lib/arrange/app";
import { deleteTripAs, editableTrip } from "@/lib/arrange/trip";
import { deleteCollectionAs, editableCollection } from "@/lib/arrange/collection";

export const dynamic = "force-dynamic";

const schema = z.object({ kind: kindSchema, slug: slugSchema });

/**
 * Deletes a trip or a collection, admins only, as its settings page does. Photos are never deleted with it: a trip's
 * become photos without a trip, a collection's stay on their trips. `done` is "later" when a big trip is finished by
 * the worker.
 */
export async function POST(request: Request) {
  const user = await apiMember(request);
  if (user instanceof Response) return user;
  const parsed = schema.safeParse(await jsonBody(request));
  if (!parsed.success) return Response.json({ error: "Say which trip or collection." }, { status: 400 });
  const { kind, slug } = parsed.data;
  try {
    let done: "done" | "later" = "done";
    if (kind === "trip") done = await deleteTripAs(user, await editableTrip(user, slug));
    else await deleteCollectionAs(user, await editableCollection(user, slug));
    revalidatePath("/", "layout");
    return Response.json({ done });
  } catch (err) {
    return arrangeFailed(err);
  }
}
