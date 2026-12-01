import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { sendMail, type Mail } from "@/lib/auth/email";
import { visibleMediaWhere } from "@/lib/auth/access";
import { NOT_TRASHED } from "@/lib/photos/trash";
import type { Renditions } from "@/lib/images/renditions";
import { unsubscribeQuery } from "./token";

/**
 * The weekly "what's new" email, for members who asked for it: what the rest of the family added over the week (new
 * trips and collections, and how many photographs went where), a few pictures, and one link to the album. It is for
 * the relatives who never open the site, so it says little and asks nothing of them.
 *
 * The pictures are fetched by the mail program, which has no sign-in, and an email is easily forwarded. So the only
 * pictures in it are ones the album already shows to anybody at all: items in a public trip or collection, fetched
 * from the address a link's preview uses (a JPEG with none of the file's metadata). Nothing private is ever put in an
 * email, as a picture or as an address that would open one; should the trip later be made private, the address stops
 * answering, as it does on the website.
 *
 * The words keep the same rule. A trip or a collection is named only when anybody at all may open it (it is public);
 * one that is private, or shared by a link, is never named, because its name can say as much as its pictures ("Mum's
 * operation") and the email sits in a mailbox the album does not guard. What was added to those is only counted:
 * "12 new photos in family-only trips and collections".
 */

export const DIGEST_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** The furthest back an email reaches, for a member whose last one was a while ago (nothing was new, or it failed). */
export const DIGEST_LONGEST_WINDOW_MS = 21 * 24 * 60 * 60 * 1000;
/** A run within this long of the last email to somebody skips them, so a retried or doubled job sends nobody two. */
export const DIGEST_MIN_GAP_MS = 6 * 24 * 60 * 60 * 1000;
/**
 * The week an email covers ends this long before it is sent, and the next one starts there. An item counts once it
 * is ready, and a Saturday-night import or a clip uploaded just before nine is still being processed when the email
 * goes: it is told of next week rather than in neither.
 */
export const DIGEST_SETTLE_MS = 12 * 60 * 60 * 1000;
export const MOST_PICTURES = 4;

/**
 * The clock the weekly email is sent by: DIGEST_TZ when it names a real zone, else the US east coast, where most of
 * the family is. A name the server does not know falls back as well, so a typo cannot stop the worker starting.
 */
export function digestTimeZone(raw: string | undefined = process.env.DIGEST_TZ): string {
  const fallback = "America/New_York";
  const zone = raw?.trim();
  if (!zone) return fallback;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return fallback;
  }
}
const MOST_LINES = 8;

export type DigestPlace = { title: string; isNew: boolean; photos: number };
export type DigestPicture = { id: string; imageVersion: number };
/** What is new in trips and collections the email may not name: only how much of it there is. */
export type FamilyOnlyNews = { photos: number; newTrips: number; newCollections: number };
export type WhatsNew = {
  /** Public trips and collections only: the ones anybody could read the name of on the album's own pages. */
  trips: DigestPlace[];
  collections: DigestPlace[];
  /** Everything in a private or link-only trip or collection, counted and never named. */
  familyOnly: FamilyOnlyNews;
  /** New photographs in no trip. */
  loose: number;
  /** Only items anybody could already see on the album's public pages. */
  pictures: DigestPicture[];
  /** New items the email cannot show, because only the family may see them. */
  hidden: number;
};

export function isEmpty(news: WhatsNew): boolean {
  const f = news.familyOnly;
  return news.trips.length === 0 && news.collections.length === 0 && news.loose === 0 && f.photos === 0 && f.newTrips === 0 && f.newCollections === 0;
}

const ANONYMOUS = { kind: "anonymous", user: null, shareTokens: new Map<string, string>() } as const;

/**
 * What the rest of the family added between `since` and `until`, as this member would see it in the album. What they
 * added themselves is left out: they know about it.
 */
export async function whatsNew(userId: string, since: Date, until: Date): Promise<WhatsNew> {
  const added = { gte: since, lt: until };
  // Finished items only, out of the trash, as every page of the album shows them to a member.
  const newItem = { ...NOT_TRASHED, status: "READY" as const, createdAt: added, uploaderId: { not: userId } };

  const [newTrips, byTrip, newCollections, byCollection] = await Promise.all([
    db.trip.findMany({ where: { createdAt: added, createdById: { not: userId }, deletingAt: null }, select: { id: true, title: true } }),
    db.photo.groupBy({ by: ["tripId"], where: newItem, _count: { _all: true } }),
    db.collection.findMany({ where: { createdAt: added, createdById: { not: userId } }, select: { id: true, title: true } }),
    db.collectionItem.groupBy({ by: ["collectionId"], where: { createdAt: added, addedById: { not: userId }, photo: { ...NOT_TRASHED, status: "READY" } }, _count: { _all: true } }),
  ]);

  const tripCounts = new Map(byTrip.filter((g) => g.tripId).map((g) => [g.tripId!, g._count._all]));
  const loose = byTrip.find((g) => g.tripId === null)?._count._all ?? 0;
  const tripRows = await db.trip.findMany({ where: { id: { in: [...new Set([...newTrips.map((t) => t.id), ...tripCounts.keys()])] }, deletingAt: null }, select: { id: true, title: true, visibility: true } });
  const newTripIds = new Set(newTrips.map((t) => t.id));
  // Named only when anybody may open it; a private or link-only one is counted below, without its name.
  const trips = tripRows.filter((t) => t.visibility === "PUBLIC").map((t) => ({ title: t.title, isNew: newTripIds.has(t.id), photos: tripCounts.get(t.id) ?? 0 }));
  const quietTrips = tripRows.filter((t) => t.visibility !== "PUBLIC");

  const collectionCounts = new Map(byCollection.map((g) => [g.collectionId, g._count._all]));
  const collectionRows = await db.collection.findMany({ where: { id: { in: [...new Set([...newCollections.map((c) => c.id), ...collectionCounts.keys()])] } }, select: { id: true, title: true, visibility: true } });
  const newCollectionIds = new Set(newCollections.map((c) => c.id));
  const collections = collectionRows.filter((c) => c.visibility === "PUBLIC").map((c) => ({ title: c.title, isNew: newCollectionIds.has(c.id), photos: collectionCounts.get(c.id) ?? 0 }));
  const quietCollections = collectionRows.filter((c) => c.visibility !== "PUBLIC");
  // Photographs, not places they were put: one on a private trip that was also added to a private collection (or to
  // two of them) is one new photo, so they are counted by their ids rather than by adding the places' counts up.
  const [onQuietTrips, inQuietCollections] = await Promise.all([
    quietTrips.length ? db.photo.findMany({ where: { ...newItem, tripId: { in: quietTrips.map((t) => t.id) } }, select: { id: true } }) : [],
    quietCollections.length
      ? db.collectionItem.findMany({
          where: { collectionId: { in: quietCollections.map((c) => c.id) }, createdAt: added, addedById: { not: userId }, photo: { ...NOT_TRASHED, status: "READY" } },
          select: { photoId: true },
          distinct: ["photoId"],
        })
      : [],
  ]);
  const familyOnly = {
    photos: new Set([...onQuietTrips.map((p) => p.id), ...inQuietCollections.map((i) => i.photoId)]).size,
    newTrips: quietTrips.filter((t) => newTripIds.has(t.id)).length,
    newCollections: quietCollections.filter((c) => newCollectionIds.has(c.id)).length,
  };

  // The album's own rule for what a visitor with no cookie and no link may see, so an email shows no more than that.
  const shown = await db.photo.findMany({
    where: { AND: [newItem, visibleMediaWhere(ANONYMOUS), { kind: { in: ["PHOTO", "VIDEO"] } }] },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: 50,
    select: { id: true, imageVersion: true, renditions: true, videoRenditions: true },
  });
  // Only ones the preview address can answer for: it is made from the medium copy, or a clip's still.
  const pictures = shown
    .filter((p) => (p.renditions as Renditions | null)?.medium || (p.videoRenditions as { poster?: unknown } | null)?.poster)
    .slice(0, MOST_PICTURES)
    .map((p) => ({ id: p.id, imageVersion: p.imageVersion }));
  const total = await db.photo.count({ where: newItem });
  const publicTotal = await db.photo.count({ where: { AND: [newItem, visibleMediaWhere(ANONYMOUS)] } });

  // Busiest first, then new ones, then by name, so the email reads the same however the database answered.
  const order = (a: DigestPlace, b: DigestPlace) => b.photos - a.photos || Number(b.isNew) - Number(a.isNew) || a.title.localeCompare(b.title);
  return { trips: trips.sort(order), collections: collections.sort(order), familyOnly, loose, pictures, hidden: total - publicTotal };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function placeLine(kind: "trip" | "collection", p: DigestPlace): string {
  const photos = p.photos ? plural(p.photos, "new photo") : "";
  if (p.isNew) return `A new ${kind}: ${p.title}${photos ? `, with ${photos}` : ""}`;
  return kind === "trip" ? `${p.title}: ${photos}` : `${p.title}: ${plural(p.photos, "photo")} added`;
}

/** What is new where the email may not say the name: how many, and of what. */
function familyOnlyLines(f: FamilyOnlyNews): string[] {
  const lines: string[] = [];
  if (f.newTrips) lines.push(f.newTrips === 1 ? "A new family-only trip" : `${f.newTrips} new family-only trips`);
  if (f.newCollections) lines.push(f.newCollections === 1 ? "A new family-only collection" : `${f.newCollections} new family-only collections`);
  if (f.photos) lines.push(`${plural(f.photos, "new photo")} in family-only trips and collections`);
  return lines;
}

/** The lines of the email, in the order they are read. */
export function digestLines(news: WhatsNew): string[] {
  const named = [...news.trips.map((t) => placeLine("trip", t)), ...news.collections.map((c) => placeLine("collection", c))];
  // The counted lines are few and always kept; it is the named ones that are cut short when there are many.
  const counted = familyOnlyLines(news.familyOnly);
  if (news.loose) counted.push(`${plural(news.loose, "new photo")} not in any trip yet`);
  const room = Math.max(1, MOST_LINES - counted.length);
  if (named.length <= room) return [...named, ...counted];
  return [...named.slice(0, room - 1), ...counted, `And ${named.length - (room - 1)} more`];
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/**
 * The email itself. `unsubscribe` is the query that turns it off for this member; the page it opens has the button,
 * and the List-Unsubscribe headers let a mail program turn it off in one press of its own (RFC 8058).
 */
export function digestEmail(to: string, news: WhatsNew, appUrl: string, unsubscribe: string): Mail {
  // "New this week": everything the email counts, trip by trip, including photos on no trip. Opened without a
  // session it goes through sign-in and lands there afterwards.
  const album = new URL("/new", appUrl).toString();
  const page = new URL(`/unsubscribe?${unsubscribe}`, appUrl).toString();
  const oneClick = new URL(`/api/digest/unsubscribe?${unsubscribe}`, appUrl).toString();
  const lines = digestLines(news);
  const unseen = news.hidden > 0 ? "Some of the new photos are for the family only, so they are not shown in this email. You will find them in the album." : null;
  const text = [
    "New in the family album:",
    "",
    ...lines.map((l) => `- ${l}`),
    "",
    ...(unseen ? [unseen, ""] : []),
    `See what is new: ${album}`,
    "",
    `You get this email because the weekly email is switched on for you. To stop it: ${page}`,
  ].join("\n");
  const pictures = news.pictures
    .map((p) => `<img src="${escapeHtml(new URL(`/api/photos/${p.id}/preview?v=${p.imageVersion}`, appUrl).toString())}" width="140" alt="New photo in the family album" style="margin:0 6px 6px 0;border-radius:6px;max-width:140px;height:auto">`)
    .join("");
  const html = [
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:17px;line-height:1.5;color:#1f2937">`,
    `<p>New in the family album:</p>`,
    `<ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>`,
    pictures ? `<p><a href="${escapeHtml(album)}">${pictures}</a></p>` : "",
    unseen ? `<p>${escapeHtml(unseen)}</p>` : "",
    `<p><a href="${escapeHtml(album)}" style="display:inline-block;background:#1e3a5f;color:#ffffff;padding:12px 20px;border-radius:6px;text-decoration:none;font-weight:bold">See what is new</a></p>`,
    `<p style="font-size:13px;color:#6b7280">You get this email because the weekly email is switched on for you. <a href="${escapeHtml(page)}">Stop these weekly emails</a>.</p>`,
    `</div>`,
  ].join("");
  return {
    to,
    subject: "What's new in the family album",
    text,
    html,
    headers: { "List-Unsubscribe": `<${oneClick}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
}

/** Turns one member's weekly email on or off. */
export async function setWeeklyDigest(userId: string, on: boolean): Promise<void> {
  await db.user.update({ where: { id: userId }, data: { weeklyDigest: on } });
}

/**
 * The weekly run: each member who asked for it, and has not had one in the last six days, is sent what is new since
 * their last email (three weeks at most, so a week that could not be sent is not lost; a week, for a first one).
 * Somebody with nothing new is sent nothing. One email failing does not stop the others, but the job then fails so
 * that it is run again for whoever missed theirs: its retry sends nobody a second copy (see DIGEST_MIN_GAP_MS).
 */
export async function sendWeeklyDigests(now = new Date()): Promise<{ sent: number; nothingNew: number; failed: number }> {
  const members = await db.user.findMany({
    where: { weeklyDigest: true, removingAt: null, OR: [{ digestSentAt: null }, { digestSentAt: { lt: new Date(now.getTime() - DIGEST_MIN_GAP_MS) } }] },
    select: { id: true, email: true, digestSentAt: true },
    orderBy: { id: "asc" },
  });
  const appUrl = env().APP_URL;
  let sent = 0;
  let nothingNew = 0;
  let failed = 0;
  for (const member of members) {
    // Both ends held back by DIGEST_SETTLE_MS, so last week's window ends where this one starts.
    const until = new Date(now.getTime() - DIGEST_SETTLE_MS);
    const since = new Date(Math.max(now.getTime() - DIGEST_LONGEST_WINDOW_MS, (member.digestSentAt?.getTime() ?? now.getTime() - DIGEST_WINDOW_MS) - DIGEST_SETTLE_MS));
    try {
      const news = await whatsNew(member.id, since, until);
      if (isEmpty(news)) {
        nothingNew++;
        continue;
      }
      await sendMail(digestEmail(member.email, news, appUrl, await unsubscribeQuery(member.id)));
      await db.user.update({ where: { id: member.id }, data: { digestSentAt: now } });
      sent++;
    } catch (err) {
      failed++;
      console.error("[digest] could not send a member their weekly email", err instanceof Error ? err.message : err);
    }
  }
  if (failed) throw new Error(`${failed} weekly ${failed === 1 ? "email" : "emails"} could not be sent (${sent} sent)`);
  return { sent, nothingNew, failed };
}
