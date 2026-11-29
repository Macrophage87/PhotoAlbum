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
 * answering, as it does on the website. Everything else is counted and named in words, which only the member reads.
 */

export const DIGEST_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** A run within this long of the last email to somebody skips them, so a retried or doubled job sends nobody two. */
export const DIGEST_MIN_GAP_MS = 6 * 24 * 60 * 60 * 1000;
export const MOST_PICTURES = 4;
const MOST_LINES = 8;

export type DigestPlace = { title: string; isNew: boolean; photos: number };
export type DigestPicture = { id: string; imageVersion: number };
export type WhatsNew = {
  trips: DigestPlace[];
  collections: DigestPlace[];
  /** New photographs in no trip. */
  loose: number;
  /** Only items anybody could already see on the album's public pages. */
  pictures: DigestPicture[];
  /** New items the email cannot show, because only the family may see them. */
  hidden: number;
};

export function isEmpty(news: WhatsNew): boolean {
  return news.trips.length === 0 && news.collections.length === 0 && news.loose === 0;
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
  const tripRows = await db.trip.findMany({ where: { id: { in: [...new Set([...newTrips.map((t) => t.id), ...tripCounts.keys()])] }, deletingAt: null }, select: { id: true, title: true } });
  const newTripIds = new Set(newTrips.map((t) => t.id));
  const trips = tripRows.map((t) => ({ title: t.title, isNew: newTripIds.has(t.id), photos: tripCounts.get(t.id) ?? 0 }));

  const collectionCounts = new Map(byCollection.map((g) => [g.collectionId, g._count._all]));
  const collectionRows = await db.collection.findMany({ where: { id: { in: [...new Set([...newCollections.map((c) => c.id), ...collectionCounts.keys()])] } }, select: { id: true, title: true } });
  const newCollectionIds = new Set(newCollections.map((c) => c.id));
  const collections = collectionRows.map((c) => ({ title: c.title, isNew: newCollectionIds.has(c.id), photos: collectionCounts.get(c.id) ?? 0 }));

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
  return { trips: trips.sort(order), collections: collections.sort(order), loose, pictures, hidden: total - publicTotal };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function placeLine(kind: "trip" | "collection", p: DigestPlace): string {
  const photos = p.photos ? plural(p.photos, "new photo") : "";
  if (p.isNew) return `A new ${kind}: ${p.title}${photos ? `, with ${photos}` : ""}`;
  return kind === "trip" ? `${p.title}: ${photos}` : `${p.title}: ${plural(p.photos, "photo")} added`;
}

/** The lines of the email, in the order they are read. */
export function digestLines(news: WhatsNew): string[] {
  const lines = [...news.trips.map((t) => placeLine("trip", t)), ...news.collections.map((c) => placeLine("collection", c))];
  if (news.loose) lines.push(`${plural(news.loose, "new photo")} not in any trip yet`);
  if (lines.length <= MOST_LINES) return lines;
  return [...lines.slice(0, MOST_LINES - 1), `And ${lines.length - (MOST_LINES - 1)} more`];
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/**
 * The email itself. `unsubscribe` is the query that turns it off for this member; the page it opens has the button,
 * and the List-Unsubscribe headers let a mail program turn it off in one press of its own (RFC 8058).
 */
export function digestEmail(to: string, news: WhatsNew, appUrl: string, unsubscribe: string): Mail {
  const album = new URL("/", appUrl).toString();
  const page = new URL(`/unsubscribe?${unsubscribe}`, appUrl).toString();
  const oneClick = new URL(`/api/digest/unsubscribe?${unsubscribe}`, appUrl).toString();
  const lines = digestLines(news);
  const unseen = news.hidden > 0 ? "Some of the new photos are for the family only, so they are not shown in this email. You will find them in the album." : null;
  const text = [
    "This week in the family album:",
    "",
    ...lines.map((l) => `- ${l}`),
    "",
    ...(unseen ? [unseen, ""] : []),
    `Open the album: ${album}`,
    "",
    `You get this email because you asked for it on your account page. To stop it: ${page}`,
  ].join("\n");
  const pictures = news.pictures
    .map((p) => `<img src="${escapeHtml(new URL(`/api/photos/${p.id}/preview?v=${p.imageVersion}`, appUrl).toString())}" width="140" alt="" style="margin:0 6px 6px 0;border-radius:6px;max-width:140px;height:auto">`)
    .join("");
  const html = [
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:17px;line-height:1.5;color:#1f2937">`,
    `<p>This week in the family album:</p>`,
    `<ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>`,
    pictures ? `<p><a href="${escapeHtml(album)}">${pictures}</a></p>` : "",
    unseen ? `<p>${escapeHtml(unseen)}</p>` : "",
    `<p><a href="${escapeHtml(album)}" style="display:inline-block;background:#1e3a5f;color:#ffffff;padding:12px 20px;border-radius:6px;text-decoration:none;font-weight:bold">Open the family album</a></p>`,
    `<p style="font-size:13px;color:#6b7280">You get this email because you asked for it on your account page. <a href="${escapeHtml(page)}">Stop these weekly emails</a>.</p>`,
    `</div>`,
  ].join("");
  return {
    to,
    subject: "What's new in the family album this week",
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
 * their last email (a week at most). Somebody with nothing new is sent nothing. One email failing does not stop the
 * others; only when every one failed does the job fail, and its retry sends nobody a second copy.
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
    const weekAgo = now.getTime() - DIGEST_WINDOW_MS;
    const since = new Date(Math.max(weekAgo, member.digestSentAt?.getTime() ?? weekAgo));
    try {
      const news = await whatsNew(member.id, since, now);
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
  if (failed && !sent) throw new Error("No weekly email could be sent");
  return { sent, nothingNew, failed };
}
