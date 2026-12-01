import { revalidatePath } from "next/cache";
import { z } from "zod";
import { apiMember, arrangeFailed, jsonBody, kindSchema, readArrangement, slugSchema } from "@/lib/arrange/app";
import { editableTrip, saveTripDetails } from "@/lib/arrange/trip";
import { editableCollection, saveCollectionDetails } from "@/lib/arrange/collection";
import { fieldErrors, tripInputSchema } from "@/lib/trips/validation";
import { collectionInputSchema } from "@/lib/collections/validation";
import { familyMembers } from "@/lib/people/members";
import { dateColumnToDay } from "@/lib/time/local-day";

export const dynamic = "force-dynamic";

const detailsSchema = z.object({
  kind: kindSchema,
  slug: slugSchema,
  title: z.string().max(1000),
  /** Left out, it stays as it is; empty or null clears it. */
  description: z.string().max(10000).nullish(),
  startDate: z.string().max(20).optional(),
  endDate: z.string().max(20).optional(),
  timezone: z.string().max(100).optional(),
  /** Who was there; empty for everyone, left out to leave it as it is. */
  participants: z.array(z.string().min(1).max(100)).max(500).nullish(),
});

/**
 * A trip's or a collection's settings for the app's arranging screen (`?kind=trip&slug=coast`): its words, its days
 * and time zone, who was there, its cover, and whether this member may delete it. Anybody but whoever made it (or an
 * admin) is told only that they may not change it.
 */
export async function GET(request: Request) {
  const user = await apiMember(request);
  if (user instanceof Response) return user;
  const q = new URL(request.url).searchParams;
  const kind = kindSchema.safeParse(q.get("kind"));
  const slug = slugSchema.safeParse(q.get("slug"));
  if (!kind.success || !slug.success) return Response.json({ error: "Say which trip or collection." }, { status: 400 });
  try {
    return Response.json(await readArrangement(user, kind.data, slug.data));
  } catch (err) {
    return arrangeFailed(err);
  }
}

/**
 * Saves its title, description and, for a trip, its days, time zone and who was there, exactly as the website's
 * settings form does: the description is judged as a hand-written one, and a new title is judged again in the
 * background. Its theme and who can see it stay as they are. Answers as GET does.
 */
export async function POST(request: Request) {
  const user = await apiMember(request);
  if (user instanceof Response) return user;
  const parsed = detailsSchema.safeParse(await jsonBody(request));
  if (!parsed.success) return Response.json({ error: "Those changes could not be read." }, { status: 400 });
  const b = parsed.data;
  try {
    if (b.kind === "trip") {
      const trip = await editableTrip(user, b.slug);
      const input = tripInputSchema.safeParse({
        title: b.title,
        description: b.description === undefined ? (trip.description ?? "") : (b.description ?? ""),
        startDate: b.startDate ?? dateColumnToDay(trip.startDate),
        endDate: b.endDate ?? dateColumnToDay(trip.endDate),
        timezone: b.timezone ?? trip.timezone,
        themeKey: trip.themeKey,
      });
      if (!input.success) return Response.json({ error: Object.values(fieldErrors(input.error))[0] ?? "Those changes could not be saved." }, { status: 400 });
      // Only the family, as the website's form offers them.
      const family = new Set((await familyMembers()).map((m) => m.id));
      const there = b.participants ? [...new Set(b.participants)].filter((id) => family.has(id)) : null;
      await saveTripDetails(trip, input.data, undefined, there);
      revalidatePath(`/trips/${b.slug}`, "layout");
    } else {
      const collection = await editableCollection(user, b.slug);
      const input = collectionInputSchema.safeParse({ title: b.title, description: b.description === undefined ? (collection.description ?? "") : (b.description ?? ""), themeKey: collection.themeKey });
      if (!input.success) return Response.json({ error: Object.values(fieldErrors(input.error))[0] ?? "Those changes could not be saved." }, { status: 400 });
      await saveCollectionDetails(collection, input.data, undefined);
      revalidatePath(`/collections/${b.slug}`, "layout");
      revalidatePath("/");
    }
    return Response.json(await readArrangement(user, b.kind, b.slug));
  } catch (err) {
    return arrangeFailed(err);
  }
}
