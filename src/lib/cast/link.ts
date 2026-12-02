import { createHmac, timingSafeEqual } from "node:crypto";
import { linkSigningKeys } from "@/lib/security/link-key";

/**
 * A television shown the album's slideshow from the phone app fetches each picture itself, and it has no way to
 * sign in: it is handed an address and nothing else. So the app is given, for each picture of the slideshow it is
 * about to cast, an address the album has signed: good for that one picture, at the size a link's preview gets
 * (a JPEG with none of the file's metadata), and only for an hour. Anyone the address reaches in that time can
 * see that picture, which is what casting to a screen in the room means; after that it opens nothing. The app asks
 * for fresh addresses before they run out (and the television asks the app when one has), so an evening's slideshow
 * goes on however long it runs, while an address seen by something else on the Wi-Fi is soon of no use.
 */
export const CAST_LINK_MS = 60 * 60 * 1000;

/**
 * How long the addresses last for an app too old to ask for fresh ones (it does not send `renew=1`), so its
 * slideshows do not stop after an hour. Also the furthest ahead any address is ever taken to be good for.
 */
export const CAST_LINK_LONGEST_MS = 6 * 60 * 60 * 1000;

/** How long the addresses given in answer to this request last: an hour for an app that renews them, or the old six. */
export function castLinkLife(params: URLSearchParams): number {
  return params.get("renew") === "1" ? CAST_LINK_MS : CAST_LINK_LONGEST_MS;
}

let cachedKeys: Buffer[] | undefined;

/**
 * Its own keys, made from the album's link-signing keys (src/lib/security/link-key.ts), so a cast link and any
 * other signed token can never stand in for each other. The first signs; any of them is accepted, for a rotation.
 */
export async function castKeys(): Promise<Buffer[]> {
  return (cachedKeys ??= (await linkSigningKeys()).map((k) => createHmac("sha256", k).update("cast-link:v1").digest()));
}

/** The key new cast links are signed with. */
export async function castKey(): Promise<Buffer> {
  return (await castKeys())[0]!;
}

function sign(key: Buffer, photoId: string, expiresAt: number): string {
  return createHmac("sha256", key).update(`cast:${photoId}:${expiresAt}`).digest("base64url");
}

/** What goes in `?cast=`: when it stops working, and the album's signature on that and the picture. */
export function signCastLink(key: Buffer, photoId: string, expiresAt: number): string {
  return `${expiresAt}.${sign(key, photoId, expiresAt)}`;
}

/** Whether this is the album's own signature for this picture and its time is not up. Anything else is no. */
export function readCastLink(key: Buffer, photoId: string, token: unknown, now: number): boolean {
  if (typeof token !== "string") return false;
  const m = /^(\d{1,15})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!m) return false;
  const expiresAt = Number(m[1]);
  const given = Buffer.from(m[2]!);
  const expected = Buffer.from(sign(key, photoId, expiresAt));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  // Never further ahead than the album itself would have signed: a clock set wrong once does not make a link for ever.
  return now < expiresAt && expiresAt - now <= CAST_LINK_LONGEST_MS + 60_000;
}

/** The address a television fetches one slide from. */
export async function castUrl(photo: { id: string; imageVersion: number }, now = Date.now(), life = CAST_LINK_MS): Promise<string> {
  return `/api/photos/${photo.id}/preview?v=${photo.imageVersion}&cast=${signCastLink(await castKey(), photo.id, now + life)}`;
}

/** A clip's own address for a television: the copy the album made for playing, signed as its still is. */
export async function castVideoUrl(photo: { id: string; imageVersion: number }, now = Date.now(), life = CAST_LINK_MS): Promise<string> {
  return `/api/photos/${photo.id}/video?v=${photo.imageVersion}&cast=${signCastLink(await castKey(), photo.id, now + life)}`;
}

export async function castLinkGood(photoId: string, token: unknown, now = Date.now()): Promise<boolean> {
  return (await castKeys()).some((key) => readCastLink(key, photoId, token, now));
}
