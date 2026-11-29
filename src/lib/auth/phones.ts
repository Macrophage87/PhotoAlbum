import type { Db } from "@/lib/db";
import { hashToken } from "./tokens";

/**
 * The phones signed in to the album's app as one member, and signing one out. The account page and the app's own
 * "Phones signed in" screen both use this, so they always agree on what is listed and what signing out does.
 */

export type Phone = {
  /** What names the phone to sign it out. It is the hash of the phone's token, never the token itself. */
  id: string;
  name: string;
  createdAt: Date;
  lastUsedAt: Date;
  /** Whether it is the phone asking: signing that one out signs the asker out. */
  thisPhone: boolean;
};

/** A member's phones, newest first. `token` is the asking phone's own, when a phone is asking. */
export async function listPhones(db: Db, userId: string, token?: string | null): Promise<Phone[]> {
  const asking = token ? hashToken(token) : null;
  const rows = await db.deviceToken.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    select: { id: true, name: true, createdAt: true, lastUsedAt: true },
  });
  return rows.map((row) => ({ ...row, thisPhone: row.id === asking }));
}

/**
 * Signs one phone out. Only ever the member's own: an id that is somebody else's names nothing, and is answered
 * exactly as one already gone. Returns whether a phone was signed out.
 */
export async function signOutPhone(db: Db, userId: string, id: string): Promise<boolean> {
  const { count } = await db.deviceToken.deleteMany({ where: { id, userId } });
  return count > 0;
}
