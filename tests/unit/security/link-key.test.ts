import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetTestDb } from "../helpers/reset";

const keys = vi.hoisted(() => ({ LINK_SIGNING_KEY: undefined as string | undefined, LINK_SIGNING_KEY_PREVIOUS: undefined as string | undefined }));
vi.mock("@/lib/env", async (orig) => {
  const actual = await orig<typeof import("@/lib/env")>();
  return { ...actual, env: () => ({ ...actual.env(), ...keys }) };
});

const ONE = "first-signing-key-of-at-least-32-characters";
const TWO = "second-signing-key-of-at-least-32-characters";

/** The modules keep their keys for the life of the process, as a restart would read the environment afresh. */
async function restart() {
  vi.resetModules();
  return { cast: await import("@/lib/cast/link"), songs: await import("@/lib/music/songs"), digest: await import("@/lib/digest/token") };
}

const castOf = (url: string) => new URL(url, "http://x").searchParams.get("cast");

describe("the key signed links are made with", () => {
  beforeEach(async () => {
    await resetTestDb();
    keys.LINK_SIGNING_KEY = undefined;
    keys.LINK_SIGNING_KEY_PREVIOUS = undefined;
  });

  it("falls back to the database's key while none is set, so nothing breaks on the deploy", async () => {
    const { cast } = await restart();
    const link = castOf(await cast.castUrl({ id: "p1", imageVersion: 1 }));
    expect(await cast.castLinkGood("p1", link)).toBe(true);
    // Another process (or a restart) agrees on the same key.
    expect(await (await restart()).cast.castLinkGood("p1", link)).toBe(true);
  });

  it("signs from the environment once set, and no longer accepts a link from the database's key", async () => {
    const before = castOf(await (await restart()).cast.castUrl({ id: "p1", imageVersion: 1 }));
    keys.LINK_SIGNING_KEY = ONE;
    const { cast, songs } = await restart();
    expect(await cast.castLinkGood("p1", before)).toBe(false);
    const now = castOf(await cast.castUrl({ id: "p1", imageVersion: 1 }));
    expect(await cast.castLinkGood("p1", now)).toBe(true);
    const song = new URL(await songs.songCastUrl("s1"), "http://x").searchParams.get("cast");
    expect(await songs.songLinkGood("s1", song)).toBe(true);
  });

  it("rotates: links made with the previous key keep working while it is set, and stop once it is gone", async () => {
    keys.LINK_SIGNING_KEY = ONE;
    const old = castOf(await (await restart()).cast.castUrl({ id: "p1", imageVersion: 1 }));
    keys.LINK_SIGNING_KEY = TWO;
    keys.LINK_SIGNING_KEY_PREVIOUS = ONE;
    const { cast } = await restart();
    expect(await cast.castLinkGood("p1", old)).toBe(true);
    const fresh = castOf(await cast.castUrl({ id: "p1", imageVersion: 1 }));
    expect(fresh).not.toBe(old);
    keys.LINK_SIGNING_KEY_PREVIOUS = undefined;
    const after = await restart();
    expect(await after.cast.castLinkGood("p1", old)).toBe(false);
    expect(await after.cast.castLinkGood("p1", fresh)).toBe(true);
  });

  it("keeps an old weekly email's unsubscribe link working after the key is set", async () => {
    const old = new URLSearchParams(await (await restart()).digest.unsubscribeQuery("u1")).get("t");
    keys.LINK_SIGNING_KEY = ONE;
    const { digest } = await restart();
    expect(await digest.unsubscribeGood("u1", old)).toBe(true);
    const fresh = new URLSearchParams(await digest.unsubscribeQuery("u1")).get("t");
    expect(fresh).not.toBe(old);
    expect(await digest.unsubscribeGood("u1", fresh)).toBe(true);
    expect(await digest.unsubscribeGood("u2", fresh)).toBe(false);
  });
});
