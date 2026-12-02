import { hashToken } from "./tokens";
import { signInClaimedAddress, type MagicLinkDeps } from "./magic-link";
import { MAX_CODE_ATTEMPTS, MAX_DAILY_CODE_FAILURES, hashSignInCode, normalizeSignInCode, sameDigest } from "./sign-in-code";

export type CodeResult =
  | { ok: true; userId: string; email: string; isNewUser: boolean }
  // wrong: not the code; none: no live code for this browser (expired, used, or asked for elsewhere);
  // locked: too many wrong tries at this email's code; lockedToday: too many wrong codes for the address today;
  // invalid: the code was right but the address may no longer sign in.
  | { ok: false; reason: "wrong" | "none" | "locked" | "lockedToday" | "invalid" };

/** Rows of SignInCodeFailure older than this are no use to the daily cap and are swept with the expired links. */
export const CODE_FAILURE_KEEP_MS = 2 * 24 * 60 * 60 * 1000;

/** The UTC day a wrong try is counted against. */
export function codeFailureDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/**
 * Sign in with the code from the email, on the browser that asked for it (see src/lib/auth/sign-in-code.ts). The
 * code uses up its link, and the link its code, so either works once and only one of them ever signs anybody in.
 *
 * Every try runs under the address's own lock (the one requestMagicLink takes), so tries at one address are taken
 * one at a time: each sees the counts the one before it left, and at most MAX_CODE_ATTEMPTS are ever compared with
 * a link's code however many arrive at once. A wrong try is also counted for the address and day in
 * SignInCodeFailure, which no new link, new browser or kept cookie starts again from nothing.
 */
export async function verifySignInCode(requestId: string, typed: unknown, deps: MagicLinkDeps): Promise<CodeResult> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const code = normalizeSignInCode(typed);
  if (!requestId) return { ok: false, reason: "none" };
  const requestHash = hashToken(requestId);
  const liveWhere = { requestHash, codeHash: { not: null }, usedAt: null, expiresAt: { gt: now } };
  const addresses = await db.magicLinkToken.findMany({ where: liveWhere, select: { email: true }, distinct: ["email"] });
  if (addresses.length === 0) return { ok: false, reason: "none" };
  const emails = addresses.map((a) => a.email).sort();
  const day = codeFailureDay(now);

  const outcome = await db.$transaction(async (tx) => {
    // In a fixed order, so two browsers holding codes for the same two addresses cannot wait on each other.
    for (const email of emails) await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`magic-link:${email}`}))::text`;
    const live = await tx.magicLinkToken.findMany({ where: { ...liveWhere, email: { in: emails } }, orderBy: { createdAt: "desc" } });
    if (live.length === 0) return { ok: false, reason: "none" } as const;
    const failures = await tx.signInCodeFailure.findMany({ where: { email: { in: emails }, day } });
    const failedToday = new Map(failures.map((f) => [f.email, f.count]));
    const dayOpen = (email: string, extra = 0) => (failedToday.get(email) ?? 0) + extra < MAX_DAILY_CODE_FAILURES;

    const open = live.filter((row) => row.codeAttempts < MAX_CODE_ATTEMPTS && dayOpen(row.email));
    if (open.length === 0) {
      // The day's cap is the one to tell: a new email's code would not work either.
      return { ok: false, reason: live.some((row) => !dayOpen(row.email)) ? "lockedToday" : "locked" } as const;
    }

    const match = code ? open.find((row) => row.codeHash && sameDigest(row.codeHash, hashSignInCode(requestId, code))) : undefined;
    if (!match) {
      // Every code this browser holds is charged, so asking for several links does not multiply the guesses, and
      // the address's count for the day goes up once.
      await tx.magicLinkToken.updateMany({ where: { id: { in: open.map((r) => r.id) } }, data: { codeAttempts: { increment: 1 } } });
      const charged = [...new Set(open.map((r) => r.email))];
      for (const email of charged) {
        await tx.signInCodeFailure.upsert({
          where: { email_day: { email, day } },
          create: { email, day, count: 1 },
          update: { count: { increment: 1 } },
        });
      }
      if (open.some((r) => r.codeAttempts + 1 < MAX_CODE_ATTEMPTS && dayOpen(r.email, 1))) return { ok: false, reason: "wrong" } as const;
      return { ok: false, reason: open.some((r) => !dayOpen(r.email, 1)) ? "lockedToday" : "locked" } as const;
    }

    // Used up atomically, exactly as the link is: a concurrent press of the link, or a second typing, loses here.
    const claimed = await tx.magicLinkToken.updateMany({ where: { id: match.id, usedAt: null }, data: { usedAt: now } });
    if (claimed.count === 0) return { ok: false, reason: "none" } as const;
    return { ok: true, email: match.email } as const;
  });
  if (!outcome.ok) return outcome;
  const result = await signInClaimedAddress(outcome.email, deps);
  return result.ok ? result : { ok: false, reason: "invalid" };
}

/** The daily sweep's share: failure counts from days the cap no longer looks at. */
export async function purgeOldCodeFailures(deps: MagicLinkDeps): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const { count } = await deps.db.signInCodeFailure.deleteMany({ where: { day: { lt: codeFailureDay(new Date(now.getTime() - CODE_FAILURE_KEEP_MS)) } } });
  return count;
}
