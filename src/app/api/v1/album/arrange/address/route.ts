import { revalidatePath } from "next/cache";
import { z } from "zod";
import { apiMember, arrangeFailed, jsonBody, kindSchema, readArrangement, slugSchema } from "@/lib/arrange/app";
import { changeTripAddress, editableTrip } from "@/lib/arrange/trip";
import { changeCollectionAddress, editableCollection } from "@/lib/arrange/collection";

export const dynamic = "force-dynamic";

const schema = z.object({ kind: kindSchema, slug: slugSchema, address: z.string().trim().min(1).max(80) });

/**
 * A new web address for a trip or a collection, as its settings page changes it: made from what was typed, never
 * following a later rename, and the old address stops working at once. Answers its settings under the new address.
 */
export async function POST(request: Request) {
  const user = await apiMember(request);
  if (user instanceof Response) return user;
  const parsed = schema.safeParse(await jsonBody(request));
  if (!parsed.success) return Response.json({ error: "Type the new address, up to 80 letters." }, { status: 400 });
  const { kind, slug, address } = parsed.data;
  try {
    const next = kind === "trip" ? await changeTripAddress(await editableTrip(user, slug), address) : await changeCollectionAddress(await editableCollection(user, slug), address);
    revalidatePath("/", "layout");
    return Response.json(await readArrangement(user, kind, next));
  } catch (err) {
    return arrangeFailed(err);
  }
}
