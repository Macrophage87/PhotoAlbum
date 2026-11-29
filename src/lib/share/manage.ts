import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { generateToken } from "@/lib/auth/tokens";
import { canEditContainer, NOT_YOUR_CONTAINER, type Editor } from "@/lib/auth/ownership";
import { rejudgeFromAction } from "@/lib/annotation/rejudge-notice";
import { visibilityWarnings } from "@/lib/visibility/settings";
import { shareableActivityUrl, shareableCollectionUrl, shareableTripUrl } from "@/lib/share/social";

/**
 * Who can open a trip, a collection or an activity, and the changing of it, for the phone app. The website does the
 * same from each one's settings page (trips/[slug]/actions.ts, collections/actions.ts, activities/actions.ts); this
 * keeps to the same rules: only whoever made it (or an admin) changes it, a link is minted the first time it is
 * shared that way and dropped when it stops being, a new link retires the old one at once, and every change in
 * exposure bumps the photos' versions so caches keyed on the old addresses stop matching.
 */

export type ShareKind = "trip" | "collection" | "activity";
export type Visibility = "PRIVATE" | "LINK" | "PUBLIC";

export type ShareChoice = { value: Visibility; label: string; help: string; /** What choosing it would open up besides this. */ warnings: string[] };

export type Sharing = {
  kind: ShareKind;
  title: string;
  visibility: Visibility;
  /** The address an outsider can open, or null while only the family can. */
  link: string | null;
  /** Whether this member may change who can see it. */
  canChange: boolean;
  choices: ShareChoice[];
  /** Photos of this one that stay visible elsewhere, more widely than it is. */
  stillExposed: string[];
};

export class ShareError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const HELP: Record<ShareKind, Record<Visibility, string>> = {
  trip: {
    PRIVATE: "Only signed-in family members can see this trip.",
    LINK: "A secret link lets relatives without accounts view everything on this trip: photos, activities and location traces.",
    PUBLIC: "Anyone can browse this trip without signing in, and it appears on the front page. Location traces show where people were and when.",
  },
  collection: {
    PRIVATE: "Only signed-in family members can see this collection.",
    LINK: "A secret link lets relatives without accounts view every photo in this collection, wherever it came from.",
    PUBLIC: "Anyone can browse this collection without signing in, and it appears on the front page. Photos from private trips become visible too.",
  },
  activity: {
    PRIVATE: "Only those who can open the trip can see this activity.",
    LINK: "A secret link lets anyone holding it see this activity's photos, track and figures, and nothing else of the trip.",
    PUBLIC: "",
  },
};
const LABEL: Record<Visibility, string> = { PRIVATE: "Family only", LINK: "Anyone with the link", PUBLIC: "Public" };

function choicesFor(kind: ShareKind, warnings: Partial<Record<Visibility, string[]>>): ShareChoice[] {
  const values: Visibility[] = kind === "activity" ? ["PRIVATE", "LINK"] : ["PRIVATE", "LINK", "PUBLIC"];
  return values.map((value) => ({ value, label: LABEL[value], help: HELP[kind][value], warnings: warnings[value] ?? [] }));
}

const tripSelect = { id: true, slug: true, title: true, visibility: true, shareToken: true, createdById: true } as const;
const collectionSelect = tripSelect;

async function loadTrip(slug: string) {
  const trip = await db.trip.findUnique({ where: { slug, deletingAt: null }, select: tripSelect });
  if (!trip) throw new ShareError("That trip is not in the album.", 404);
  return trip;
}

async function loadCollection(slug: string) {
  const collection = await db.collection.findUnique({ where: { slug }, select: collectionSelect });
  if (!collection) throw new ShareError("That collection is not in the album.", 404);
  return collection;
}

async function loadActivity(slug: string, id: string) {
  const trip = await loadTrip(slug);
  const activity = await db.activity.findFirst({ where: { id, tripId: trip.id }, select: { id: true, title: true, shareToken: true } });
  if (!activity) throw new ShareError("That activity is not on this trip.", 404);
  return { trip, activity };
}

/** Who can see it now, and what each choice would open up. */
export async function readSharing(user: Editor, kind: ShareKind, slug: string, activityId?: string | null): Promise<Sharing> {
  const appUrl = env().APP_URL;
  if (kind === "activity") {
    const { trip, activity } = await loadActivity(slug, activityId ?? "");
    return {
      kind,
      title: activity.title,
      visibility: activity.shareToken ? "LINK" : "PRIVATE",
      link: shareableActivityUrl(activity, appUrl),
      canChange: canEditContainer(user, trip),
      choices: choicesFor(kind, {}),
      stillExposed: [],
    };
  }
  const c = kind === "trip" ? await loadTrip(slug) : await loadCollection(slug);
  const link = kind === "trip" ? shareableTripUrl(c, appUrl) : shareableCollectionUrl(c, appUrl);
  const warnings = await visibilityWarnings(kind, c.id, c.visibility, `this ${kind}`);
  return {
    kind,
    title: c.title,
    visibility: c.visibility,
    link,
    canChange: canEditContainer(user, c),
    choices: choicesFor(kind, warnings.byTarget),
    stillExposed: warnings.stillExposed,
  };
}

export type ShareChange = { visibility?: Visibility; newLink?: boolean };

/** Changes who can see it, or swaps its link for a new one, as its maker (or an admin) may on the website. */
export async function changeSharing(user: Editor, kind: ShareKind, slug: string, activityId: string | null | undefined, change: ShareChange): Promise<Sharing> {
  if (kind === "activity") {
    const { trip, activity } = await loadActivity(slug, activityId ?? "");
    if (!canEditContainer(user, trip)) throw new ShareError(NOT_YOUR_CONTAINER, 403);
    if (change.visibility === "PUBLIC") throw new ShareError("An activity can be shared by link, never made public.", 400);
    const want = change.visibility ? change.visibility === "LINK" : Boolean(activity.shareToken);
    const fresh = want && (!activity.shareToken || change.newLink);
    if (want !== Boolean(activity.shareToken) || fresh) {
      // Only while its trip is not being deleted, as on the website.
      const shared = await db.activity.updateMany({ where: { id: activity.id, trip: { deletingAt: null } }, data: { shareToken: want ? generateToken() : null } });
      if (!shared.count) throw new ShareError("That trip is not in the album.", 404);
      await db.photo.updateMany({ where: { activityId: activity.id }, data: { updatedAt: new Date(), imageVersion: { increment: 1 } } });
      revalidatePath(`/trips/${slug}/activities/${activity.id}`);
    }
    return readSharing(user, kind, slug, activityId);
  }

  if (kind === "trip") {
    const trip = await loadTrip(slug);
    if (!canEditContainer(user, trip)) throw new ShareError(NOT_YOUR_CONTAINER, 403);
    const visibility = change.visibility ?? trip.visibility;
    const changed = visibility !== trip.visibility;
    const rotate = !changed && change.newLink && trip.visibility === "LINK";
    if (changed || rotate) {
      const shareToken = visibility === "LINK" ? (rotate ? generateToken() : (trip.shareToken ?? generateToken())) : null;
      const done = await db.trip.updateMany({ where: { id: trip.id, deletingAt: null }, data: { visibility, shareToken } });
      if (!done.count) throw new ShareError("That trip is not in the album.", 404);
      await db.photo.updateMany({ where: { tripId: trip.id }, data: { updatedAt: new Date(), imageVersion: { increment: 1 } } });
      // Whether a word of its title gives anything away depends on who may open it: judged again in the background.
      if (changed) await rejudgeFromAction({ tripId: trip.id });
      revalidatePath("/");
      revalidatePath(`/trips/${slug}`, "layout");
    }
    return readSharing(user, kind, slug);
  }

  const collection = await loadCollection(slug);
  if (!canEditContainer(user, collection)) throw new ShareError(NOT_YOUR_CONTAINER, 403);
  const visibility = change.visibility ?? collection.visibility;
  const changed = visibility !== collection.visibility;
  const rotate = !changed && change.newLink && collection.visibility === "LINK";
  if (changed || rotate) {
    const shareToken = visibility === "LINK" ? (rotate ? generateToken() : (collection.shareToken ?? generateToken())) : null;
    await db.collection.update({ where: { id: collection.id }, data: { visibility, shareToken } });
    await db.photo.updateMany({ where: { collections: { some: { collectionId: collection.id } } }, data: { updatedAt: new Date(), imageVersion: { increment: 1 } } });
    if (changed) await rejudgeFromAction({ collectionId: collection.id });
    revalidatePath("/");
    revalidatePath(`/collections/${slug}`, "layout");
  }
  return readSharing(user, kind, slug);
}
