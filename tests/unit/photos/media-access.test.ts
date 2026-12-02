import { describe, expect, it } from "vitest";
import { mediaBytesAllowed, mediaCacheControl } from "@/lib/photos/access";
import type { Viewer } from "@/lib/auth/viewer";

const anon: Viewer = { kind: "anonymous", user: null, shareTokens: new Map() };
const linkTrip = { id: "t1", visibility: "LINK" as const, shareToken: "tok" };
const linkCol = { id: "c1", visibility: "LINK" as const, shareToken: "ctok" };

describe("media bytes with a share token in the query", () => {
  it("accepts the token of a LINK container holding the item, for the right kind", () => {
    expect(mediaBytesAllowed(anon, { trip: linkTrip, collections: [] }, { token: "tok", kind: "trip" })).toBe(true);
    expect(mediaBytesAllowed(anon, { trip: linkTrip, collections: [] }, { token: "tok", kind: null })).toBe(true);
    expect(mediaBytesAllowed(anon, { trip: null, collections: [linkCol] }, { token: "ctok", kind: "collection" })).toBe(true);
  });
  it("rejects a token of the wrong kind, a stale token, or a container that does not hold the item", () => {
    expect(mediaBytesAllowed(anon, { trip: null, collections: [linkCol] }, { token: "ctok", kind: "trip" })).toBe(false);
    expect(mediaBytesAllowed(anon, { trip: linkTrip, collections: [] }, { token: "old", kind: "trip" })).toBe(false);
    expect(mediaBytesAllowed(anon, { trip: { ...linkTrip, visibility: "PRIVATE" }, collections: [] }, { token: "tok", kind: "trip" })).toBe(false);
  });
  it("refuses a trashed item whatever token is in the address, and still serves it to members", () => {
    const trashedAt = new Date();
    const activity = { id: "a1", shareToken: "atok" };
    expect(mediaBytesAllowed(anon, { trip: linkTrip, collections: [], trashedAt }, { token: "tok", kind: "trip" })).toBe(false);
    expect(mediaBytesAllowed(anon, { trip: null, collections: [linkCol], trashedAt }, { token: "ctok", kind: "collection" })).toBe(false);
    expect(mediaBytesAllowed(anon, { trip: null, collections: [], activity, trashedAt }, { token: "atok", kind: "activity" })).toBe(false);
    // The same item out of the trash is served on each of those tokens, so it is the trash that refuses it.
    expect(mediaBytesAllowed(anon, { trip: null, collections: [], activity }, { token: "atok", kind: "activity" })).toBe(true);
    const member: Viewer = { kind: "user", user: { id: "u", email: "u@example.com", name: null, role: "MEMBER" }, shareTokens: new Map() };
    expect(mediaBytesAllowed(member, { trip: linkTrip, collections: [], trashedAt })).toBe(true);
  });
});

describe("cache headers", () => {
  it("lets shared caches keep only publicly viewable items", () => {
    expect(mediaCacheControl({ trip: { id: "t", visibility: "PUBLIC", shareToken: null }, collections: [] }, true)).toMatch(/^public/);
    expect(mediaCacheControl({ trip: linkTrip, collections: [] }, true)).toMatch(/^private/);
    // A versioned address names one picture as it is, so even a private one is kept for good, by the browser only.
    expect(mediaCacheControl({ trip: linkTrip, collections: [] }, true)).toBe("private, max-age=31536000, immutable");
    expect(mediaCacheControl({ trip: null, collections: [] }, false)).toContain("must-revalidate");
  });

  it("never lets anybody keep a public item for long, since its trip may be made private later", () => {
    const pub = mediaCacheControl({ trip: { id: "t", visibility: "PUBLIC", shareToken: null }, collections: [] }, true);
    expect(pub).not.toContain("immutable");
    expect(pub).not.toContain("31536000");
    const maxAge = Number(/max-age=(\d+)/.exec(pub)?.[1]);
    const shared = Number(/s-maxage=(\d+)/.exec(pub)?.[1]);
    expect(maxAge).toBeLessThanOrEqual(3600);
    expect(shared).toBeLessThanOrEqual(300);
  });
});
