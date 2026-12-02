import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [] }) }));
// A mail server that never answers: the phone must get its token all the same.
const sendMail = vi.hoisted(() => vi.fn(() => new Promise<void>(() => {})));
vi.mock("@/lib/auth/email", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/email")>()), sendMail }));

import { appScheme, challengeOf, createPhoneLink, isChallenge, PHONE_LINK_TTL_MS, redeemPhoneLink } from "@/lib/auth/phone-link";
import { readDeviceUser } from "@/lib/auth/device-token";
import { generateToken, hashToken } from "@/lib/auth/tokens";
import { POST as exchange } from "@/app/api/v1/phone-link/route";

const post = (body: unknown) => exchange(new Request("http://localhost/api/v1/phone-link", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));

describe("connecting a phone through the album's own sign-in", () => {
  let userId: string;
  const verifier = generateToken();
  const challenge = challengeOf(verifier);
  beforeEach(async () => {
    await resetTestDb();
    userId = (await db.user.create({ data: { email: "pat@example.com", name: "Pat" } })).id;
  });

  it("knows a challenge by its shape, and the app by its link scheme", () => {
    expect(isChallenge(challenge)).toBe(true);
    expect(isChallenge("short")).toBe(false);
    expect(isChallenge(undefined)).toBe(false);
    expect(appScheme("familyalbum-debug")).toBe("familyalbum-debug");
    expect(appScheme("javascript")).toBe("familyalbum");
    expect(appScheme(undefined)).toBe("familyalbum");
  });

  it("gives the phone a token for the code and the secret together, once", async () => {
    const code = await createPhoneLink(db, userId, challenge, "Pixel 9");
    expect(await db.phoneLink.count({ where: { id: code } })).toBe(0);
    expect(await db.phoneLink.count({ where: { id: hashToken(code) } })).toBe(1);
    const linked = await redeemPhoneLink(db, code, verifier);
    expect(linked?.name).toBe("Pixel 9");
    expect((await readDeviceUser(db, linked!.token))?.id).toBe(userId);
    expect(await redeemPhoneLink(db, code, verifier)).toBeNull();
    expect(await db.deviceToken.count()).toBe(1);
  });

  it("is worth nothing to an app that caught the code but does not hold the secret, which cannot use it up either", async () => {
    const code = await createPhoneLink(db, userId, challenge);
    expect(await redeemPhoneLink(db, code, generateToken())).toBeNull();
    expect(await redeemPhoneLink(db, code, generateToken())).toBeNull();
    expect(await db.deviceToken.count()).toBe(0);
    // The member's own app, holding the secret, still finishes; after that the code is gone.
    expect((await redeemPhoneLink(db, code, verifier))?.userId).toBe(userId);
    expect(await redeemPhoneLink(db, code, verifier)).toBeNull();
    expect(await db.deviceToken.count()).toBe(1);
  });

  it("replaces the earlier line when the same phone's browser connects a phone of the same name again", async () => {
    const session = hashToken(generateToken());
    const first = await redeemPhoneLink(db, await createPhoneLink(db, userId, challenge, "Pixel 9", new Date(), session), verifier);
    const second = await redeemPhoneLink(db, await createPhoneLink(db, userId, challenge, "Pixel 9", new Date(), session), verifier);
    expect(await readDeviceUser(db, first!.token)).toBeNull();
    expect((await readDeviceUser(db, second!.token))?.id).toBe(userId);
    // Another phone from the same browser, or the same name from another browser, is a phone of its own.
    await redeemPhoneLink(db, await createPhoneLink(db, userId, challenge, "Tablet", new Date(), session), verifier);
    await redeemPhoneLink(db, await createPhoneLink(db, userId, challenge, "Pixel 9", new Date(), hashToken(generateToken())), verifier);
    expect(await db.deviceToken.count({ where: { userId } })).toBe(3);
  });

  it("limits how often one client may try the exchange", async () => {
    const from = (n: number) => exchange(new Request("http://localhost/api/v1/phone-link", { method: "POST", headers: { "x-forwarded-for": "203.0.113.77" }, body: JSON.stringify({ code: generateToken(), verifier: generateToken(), n }) }));
    const answers: number[] = [];
    for (let i = 0; i < 21; i++) answers.push((await from(i)).status);
    expect(answers.slice(0, 20).every((s) => s === 400)).toBe(true);
    expect(answers[20]).toBe(429);
  });

  it("stops working after ten minutes", async () => {
    const code = await createPhoneLink(db, userId, challenge);
    expect(await redeemPhoneLink(db, code, verifier, new Date(Date.now() + PHONE_LINK_TTL_MS + 1000))).toBeNull();
    expect(await db.deviceToken.count()).toBe(0);
  });

  it("keeps one pending yes per member, and none for a member being removed", async () => {
    const first = await createPhoneLink(db, userId, challenge);
    const second = await createPhoneLink(db, userId, challenge);
    expect(await db.phoneLink.count()).toBe(1);
    expect(await redeemPhoneLink(db, first, verifier)).toBeNull();
    await db.user.update({ where: { id: userId }, data: { removingAt: new Date() } });
    expect(await redeemPhoneLink(db, second, verifier)).toBeNull();
  });

  it("refuses anything that is not a code and a secret", async () => {
    expect(await redeemPhoneLink(db, undefined, verifier)).toBeNull();
    expect(await redeemPhoneLink(db, "nope", "nope")).toBeNull();
    await expect(createPhoneLink(db, userId, "not a challenge")).rejects.toThrow();
  });

  it("answers the app over the route", async () => {
    const code = await createPhoneLink(db, userId, challenge, "Pixel 9");
    expect((await post("not json")).status).toBe(400);
    expect((await post({ code })).status).toBe(400);
    // A new yes replaces the member's earlier one.
    const again = await createPhoneLink(db, userId, challenge, "Pixel 9");
    const ok = await post({ code: again, verifier });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { token: string; name: string };
    expect(body.name).toBe("Pixel 9");
    expect((await readDeviceUser(db, body.token))?.id).toBe(userId);
    // The member is emailed, and the answer did not wait for that mail (which never finishes here).
    expect(sendMail).toHaveBeenCalled();
  });
});
