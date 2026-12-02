import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { MAX_OUTSTANDING_LINKS, requestMagicLink, verifyMagicLink } from "@/lib/auth/magic-link";
import { MAX_CODE_ATTEMPTS, MAX_DAILY_CODE_FAILURES, formatSignInCode, generateSignInCode, normalizeSignInCode, signInRequestCookieOptions } from "@/lib/auth/sign-in-code";
import { verifySignInCode } from "@/lib/auth/sign-in-code-check";
import { generateToken } from "@/lib/auth/tokens";
import { RateLimiter, allowSignInCode } from "@/lib/auth/rate-limit";
import { resetTestDb } from "../helpers/reset";

const T0 = new Date("2026-01-01T12:00:00Z");
const deps = (now = T0) => ({ db, now: () => now });
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

async function ask(email: string, requestId: string, now = T0) {
  const req = await requestMagicLink(email, deps(now), { requestId });
  if (!req.ok || !req.code) throw new Error(`no code: ${JSON.stringify(req)}`);
  return req;
}

describe("the sign-in code", () => {
  beforeEach(async () => {
    await resetTestDb();
    await db.user.create({ data: { email: "gran@example.com", role: "MEMBER" } });
    await db.user.create({ data: { email: "owner@example.com", role: "ADMIN" } });
  });

  it("is six digits, forgives spaces and dashes, and is shown in two halves", () => {
    for (let i = 0; i < 50; i++) expect(generateSignInCode()).toMatch(/^\d{6}$/);
    expect(normalizeSignInCode(" 012 345 ")).toBe("012345");
    expect(normalizeSignInCode("012-345")).toBe("012345");
    expect(normalizeSignInCode("12345")).toBeNull();
    expect(normalizeSignInCode("12345a")).toBeNull();
    expect(normalizeSignInCode(null)).toBeNull();
    expect(formatSignInCode("012345")).toBe("012 345");
  });

  it("keeps the asking browser's cookie for every page, so the invitation page's code box gets it too", () => {
    // The invite page's form posts to /invite/<token>: a cookie kept to /auth was never sent there.
    expect(signInRequestCookieOptions()).toMatchObject({ path: "/", httpOnly: true, sameSite: "lax" });
  });

  it("signs in the browser that asked, and is kept only as hashes", async () => {
    const requestId = generateToken();
    const req = await ask("gran@example.com", requestId);
    const row = await db.magicLinkToken.findFirstOrThrow({ where: { email: "gran@example.com" } });
    expect(row.codeHash).not.toContain(req.code);
    expect(row.requestHash).not.toBe(requestId);
    const res = await verifySignInCode(requestId, formatSignInCode(req.code!), deps());
    expect(res).toMatchObject({ ok: true, email: "gran@example.com", isNewUser: false });
  });

  it("does nothing in another browser, even with the right code", async () => {
    const req = await ask("gran@example.com", generateToken());
    expect(await verifySignInCode(generateToken(), req.code, deps())).toEqual({ ok: false, reason: "none" });
    expect(await verifySignInCode("", req.code, deps())).toEqual({ ok: false, reason: "none" });
  });

  it("works once, and using it uses up the link too (and the other way round)", async () => {
    const requestId = generateToken();
    const first = await ask("gran@example.com", requestId);
    expect((await verifySignInCode(requestId, first.code, deps())).ok).toBe(true);
    expect(await verifySignInCode(requestId, first.code, deps())).toEqual({ ok: false, reason: "none" });
    expect(await verifyMagicLink(first.token, deps())).toEqual({ ok: false, reason: "used" });

    const second = await ask("gran@example.com", requestId);
    expect((await verifyMagicLink(second.token, deps())).ok).toBe(true);
    expect(await verifySignInCode(requestId, second.code, deps())).toEqual({ ok: false, reason: "none" });
  });

  it("stops working when the link expires", async () => {
    const requestId = generateToken();
    const req = await ask("gran@example.com", requestId);
    const later = new Date(T0.getTime() + 16 * 60 * 1000);
    expect(await verifySignInCode(requestId, req.code, deps(later))).toEqual({ ok: false, reason: "none" });
  });

  it("allows only a few wrong tries, and then not even the right code, while the link still works", async () => {
    const requestId = generateToken();
    const req = await ask("gran@example.com", requestId);
    for (let i = 1; i < MAX_CODE_ATTEMPTS; i++) expect(await verifySignInCode(requestId, wrong(req.code!), deps())).toEqual({ ok: false, reason: "wrong" });
    expect(await verifySignInCode(requestId, wrong(req.code!), deps())).toEqual({ ok: false, reason: "locked" });
    expect(await verifySignInCode(requestId, req.code, deps())).toEqual({ ok: false, reason: "locked" });
    expect((await verifyMagicLink(req.token, deps())).ok).toBe(true);
  });

  it("charges a wrong try against every code the browser holds, so asking again does not buy more guesses", async () => {
    const requestId = generateToken();
    const reqs = [];
    for (let i = 0; i < MAX_OUTSTANDING_LINKS; i++) reqs.push(await ask("gran@example.com", requestId));
    for (let i = 0; i < MAX_CODE_ATTEMPTS; i++) await verifySignInCode(requestId, "000000" === reqs[0].code ? "000001" : "000000", deps());
    const rows = await db.magicLinkToken.findMany({ where: { email: "gran@example.com" } });
    // A guess could by chance be one of the three codes; otherwise every row has taken every wrong try.
    if (!reqs.some((r) => r.code === "000000" || r.code === "000001")) expect(rows.every((r) => r.codeAttempts === MAX_CODE_ATTEMPTS)).toBe(true);
  });

  it("caps wrong tries for an address over a day, across fresh requests", async () => {
    let tries = 0;
    let locked = false;
    for (let round = 0; round < 10 && !locked; round++) {
      const requestId = generateToken();
      const now = new Date(T0.getTime() + round * 16 * 60 * 1000);
      const req = await ask("gran@example.com", requestId, now);
      for (let i = 0; i < MAX_CODE_ATTEMPTS; i++) {
        const res = await verifySignInCode(requestId, wrong(req.code!), deps(now));
        tries++;
        if (!res.ok && res.reason === "lockedToday") {
          locked = true;
          break;
        }
        if (!res.ok && res.reason === "locked") break;
      }
    }
    expect(locked).toBe(true);
    expect(tries).toBe(MAX_DAILY_CODE_FAILURES);
  });

  it("caps wrong tries for an address over a day when one browser keeps asking for fresh links", async () => {
    const requestId = generateToken();
    let tries = 0;
    let last: Awaited<ReturnType<typeof verifySignInCode>> | undefined;
    for (let round = 0; round < 12; round++) {
      const now = new Date(T0.getTime() + round * 16 * 60 * 1000);
      const req = await ask("gran@example.com", requestId, now);
      for (let i = 0; i < MAX_CODE_ATTEMPTS; i++) {
        last = await verifySignInCode(requestId, wrong(req.code!), deps(now));
        if (!last.ok && last.reason !== "wrong") break;
        tries++;
      }
    }
    expect(tries).toBeLessThan(MAX_DAILY_CODE_FAILURES);
    expect(last).toEqual({ ok: false, reason: "lockedToday" });
    // Even the right code is refused for the rest of the day, while the link still works; the next day codes work again.
    const late = new Date(T0.getTime() + 12 * 16 * 60 * 1000);
    const req = await ask("gran@example.com", requestId, late);
    expect(await verifySignInCode(requestId, req.code, deps(late))).toEqual({ ok: false, reason: "lockedToday" });
    const tomorrow = new Date("2026-01-02T09:00:00Z");
    const fresh = await ask("gran@example.com", requestId, tomorrow);
    expect(await verifySignInCode(requestId, fresh.code, deps(tomorrow))).toMatchObject({ ok: true, email: "gran@example.com" });
    expect((await verifyMagicLink(req.token, deps(late))).ok).toBe(true);
  });

  it("compares at most the allowed number of guesses when many arrive at once", async () => {
    const requestId = generateToken();
    const req = await ask("gran@example.com", requestId);
    const guesses = Array.from({ length: 30 }, () => verifySignInCode(requestId, wrong(req.code!), deps()));
    const results = await Promise.all(guesses);
    expect(results.filter((r) => !r.ok && r.reason === "wrong").length).toBe(MAX_CODE_ATTEMPTS - 1);
    expect(results.every((r) => !r.ok && (r.reason === "wrong" || r.reason === "locked"))).toBe(true);
    const row = await db.magicLinkToken.findFirstOrThrow({ where: { email: "gran@example.com" } });
    expect(row.codeAttempts).toBe(MAX_CODE_ATTEMPTS);
    const day = await db.signInCodeFailure.findFirstOrThrow({ where: { email: "gran@example.com" } });
    expect(day.count).toBe(MAX_CODE_ATTEMPTS);
  });

  it("still lets somebody who mistypes a couple of times in", async () => {
    const requestId = generateToken();
    const req = await ask("gran@example.com", requestId);
    expect(await verifySignInCode(requestId, wrong(req.code!), deps())).toEqual({ ok: false, reason: "wrong" });
    expect(await verifySignInCode(requestId, "12", deps())).toEqual({ ok: false, reason: "wrong" });
    expect(await verifySignInCode(requestId, req.code, deps())).toMatchObject({ ok: true, email: "gran@example.com" });
  });

  it("treats a stranger's address exactly like a member's wrong code", async () => {
    const requestId = generateToken();
    const req = await requestMagicLink("stranger@example.com", deps(), { requestId });
    expect(req).toEqual({ ok: false, reason: "not_invited" });
    expect(await verifySignInCode(requestId, "123456", deps())).toEqual({ ok: false, reason: "wrong" });
  });

  it("a code typed for a member being removed signs nobody in", async () => {
    const requestId = generateToken();
    const req = await ask("gran@example.com", requestId);
    await db.user.update({ where: { email: "gran@example.com" }, data: { removingAt: new Date() } });
    expect(await verifySignInCode(requestId, req.code, deps())).toEqual({ ok: false, reason: "invalid" });
  });

  it("throttles tries per client network", () => {
    const limiter = new RateLimiter(2, 60_000);
    expect(allowSignInCode("203.0.113.5", limiter)).toBe(true);
    expect(allowSignInCode("203.0.113.5", limiter)).toBe(true);
    expect(allowSignInCode("203.0.113.5", limiter)).toBe(false);
    expect(allowSignInCode(null, limiter)).toBe(true);
  });
});
