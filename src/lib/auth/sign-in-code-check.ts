import type { Db } from "@/lib/db";
import { hashToken } from "./tokens";
import { signInClaimedAddress, type MagicLinkDeps } from "./magic-link";
import { MAX_CODE_ATTEMPTS, MAX_DAILY_CODE_FAILURES, hashSignInCode, normalizeSignInCode, sameDigest } from "./sign-in-code";

export type CodeResult =
  | { ok: true; userId: string; email: string; isNewUser: boolean }
  // wrong: not the code; none: no live code for this browser (expired, used, or asked for elsewhere);
  // locked: too many wrong tries; invalid: the code was right but the address may no longer sign in.
  | { ok: false; reason: "wrong" | "none" | "locked" | "invalid" };

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Sign in with the code from the email, on the browser that asked for it (see src/lib/auth/sign-in-code.ts). The
 * code uses up its link, and the link its code, so either works once and only one of them ever signs anybody in.
 */
export async function verifySignInCode(requestId: string, typed: unknown, deps: MagicLinkDeps): Promise<CodeResult> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const code = normalizeSignInCode(typed);
  if (!requestId) return { ok: false, reason: "none" };
  const live = await db.magicLinkToken.findMany({
    where: { requestHash: hashToken(requestId), codeHash: { not: null }, usedAt: null, expiresAt: { gt: now } },
    orderBy: { createdAt: "desc" },
  });
  if (live.length === 0) return { ok: false, reason: "none" };

  const open = [];
  for (const row of live) {
    if (row.codeAttempts >= MAX_CODE_ATTEMPTS) continue;
    if ((await dailyFailures(db, row.email, now)) >= MAX_DAILY_CODE_FAILURES) continue;
    open.push(row);
  }
  if (open.length === 0) return { ok: false, reason: "locked" };

  const match = code ? open.find((row) => row.codeHash && sameDigest(row.codeHash, hashSignInCode(requestId, code))) : undefined;
  if (!match) {
    // Every code this browser holds is charged, so asking for several links does not multiply the guesses.
    await db.magicLinkToken.updateMany({ where: { id: { in: open.map((r) => r.id) } }, data: { codeAttempts: { increment: 1 } } });
    const left = open.some((r) => r.codeAttempts + 1 < MAX_CODE_ATTEMPTS);
    return { ok: false, reason: left ? "wrong" : "locked" };
  }

  // Used up atomically, exactly as the link is: a concurrent press of the link, or a second typing, loses here.
  const claimed = await db.magicLinkToken.updateMany({ where: { id: match.id, usedAt: null }, data: { usedAt: now } });
  if (claimed.count === 0) return { ok: false, reason: "none" };
  const result = await signInClaimedAddress(match.email, deps);
  return result.ok ? result : { ok: false, reason: "invalid" };
}

/**
 * Wrong codes typed for this address in the last day, over all its links. A wrong try is charged to every link of
 * the browser that typed it, so each browser's tries count once (its busiest link), not once per link.
 */
async function dailyFailures(db: Db, email: string, now: Date): Promise<number> {
  const rows = await db.magicLinkToken.findMany({
    where: { email, codeAttempts: { gt: 0 }, createdAt: { gt: new Date(now.getTime() - DAY_MS) } },
    select: { requestHash: true, codeAttempts: true },
  });
  const perBrowser = new Map<string, number>();
  for (const r of rows) perBrowser.set(r.requestHash ?? "", Math.max(perBrowser.get(r.requestHash ?? "") ?? 0, r.codeAttempts));
  return [...perBrowser.values()].reduce((a, b) => a + b, 0);
}
