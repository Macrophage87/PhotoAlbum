import { createHmac, timingSafeEqual } from "node:crypto";
import { formKey } from "@/lib/notes/token";
import { linkSigningKeys } from "@/lib/security/link-key";

/**
 * The link at the foot of every weekly email stops the emails with one click, without signing in: a relative who
 * never opens the album should not need a sign-in link to make the album stop writing to them. So the link carries
 * the member's id and the album's signature on it. It never expires, since an old email's link should still work,
 * and all it can ever do is turn that one member's weekly email off, which they can turn on again on their account.
 */
let cachedKeys: Buffer[] | undefined;

const derive = (base: Buffer) => createHmac("sha256", base).update("weekly-digest-unsubscribe:v1").digest();

/**
 * Its own keys, made from the album's link-signing keys (src/lib/security/link-key.ts), so this token and a cast
 * link or a note form's can never stand in for each other. The first signs. The key the database keeps is always
 * accepted as well: the link only turns one member's weekly email off, and an email sent before LINK_SIGNING_KEY was
 * set should still be able to.
 */
export async function digestKeys(): Promise<Buffer[]> {
  if (cachedKeys) return cachedKeys;
  const keys = (await linkSigningKeys()).map(derive);
  const fromDatabase = derive(await formKey());
  return (cachedKeys = keys.some((k) => k.equals(fromDatabase)) ? keys : [...keys, fromDatabase]);
}

/** The key new unsubscribe links are signed with. */
export async function digestKey(): Promise<Buffer> {
  return (await digestKeys())[0]!;
}

export function signUnsubscribe(key: Buffer, userId: string): string {
  return createHmac("sha256", key).update(`unsubscribe:${userId}`).digest("base64url");
}

/** Whether this is the album's own signature for this member. Anything else, of any shape, is no. */
export function readUnsubscribe(key: Buffer, userId: unknown, token: unknown): boolean {
  if (typeof userId !== "string" || typeof token !== "string") return false;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(userId) || !/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
  const given = Buffer.from(token);
  const expected = Buffer.from(signUnsubscribe(key, userId));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** The query both unsubscribe addresses carry: the page with its button, and the one mail programs post to. */
export async function unsubscribeQuery(userId: string): Promise<string> {
  return new URLSearchParams({ u: userId, t: signUnsubscribe(await digestKey(), userId) }).toString();
}

export async function unsubscribeGood(userId: unknown, token: unknown): Promise<boolean> {
  return (await digestKeys()).some((key) => readUnsubscribe(key, userId, token));
}
