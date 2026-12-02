import { env } from "@/lib/env";
import { formKey } from "@/lib/notes/token";

/**
 * The secret the album's signed links are made from: a television's cast link (one picture or song, for a few
 * hours, without signing in) and the weekly email's unsubscribe link. A cast link opens a private photograph, so
 * whoever holds this secret can make one for any photograph: it belongs in the environment (LINK_SIGNING_KEY),
 * backed up with the rest of .env, and not in the database, whose copies go to backups and to staging.
 *
 * Rotating it: put the current value in LINK_SIGNING_KEY_PREVIOUS and a new one in LINK_SIGNING_KEY, and restart.
 * Links already handed out keep working while the previous key is set; new ones are made with the new key. After a
 * day (cast links last six hours) the previous one can be removed.
 *
 * Without LINK_SIGNING_KEY the album falls back to the random key it keeps in the database, as it always has, so
 * nothing stops working on the deploy that brings this; the Admin page then says to set it. Once it is set, cast
 * links signed with the database key stop working (a slideshow on a television is simply started again), while an
 * old weekly email's unsubscribe link keeps working (see digest/token.ts).
 *
 * Returned first is the key to sign with; every key in the list is accepted.
 */
export async function linkSigningKeys(): Promise<Buffer[]> {
  const e = env();
  if (!e.LINK_SIGNING_KEY) return [await formKey()];
  return [e.LINK_SIGNING_KEY, e.LINK_SIGNING_KEY_PREVIOUS].filter((k): k is string => Boolean(k)).map((k) => Buffer.from(k, "utf8"));
}

/** Whether links are signed with the database's key because LINK_SIGNING_KEY is not set, for the Admin page. */
export function linkKeyFromDatabase(): boolean {
  return !env().LINK_SIGNING_KEY;
}
