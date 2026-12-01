import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import type { Viewer } from "@/lib/auth/viewer";
import { resetTestDb } from "../helpers/reset";

/** A sidecar busy behind an import's face detection: it takes the request and does not answer. */
let server: Server;
let member: Viewer;

describe("searching while the ML sidecar is busy", () => {
  beforeAll(async () => {
    server = createServer(() => undefined);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    process.env.ML_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.ML_TOKEN = "test-token";
    await resetTestDb();
    const u = await db.user.create({ data: { email: "dana@example.com", name: "Dana", role: "MEMBER" } });
    member = { kind: "user", user: { id: u.id, email: u.email, name: u.name, role: "MEMBER" }, shareTokens: new Map() };
    await db.photo.create({ data: { originalName: "x.jpg", mimeType: "image/jpeg", storageKey: "k", originalPath: "k/o.jpg", sizeBytes: 1, status: "READY", uploaderId: u.id, caption: "Lobster rolls on the dock" } });
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
    delete process.env.ML_URL;
    delete process.env.ML_TOKEN;
  });

  it("matches the words within a couple of seconds, and says the results may be partial", async () => {
    const { searchMediaWithStatus, QUERY_EMBED_DEADLINE_MS } = await import("@/lib/search/query");
    const started = Date.now();
    const { hits, partial } = await searchMediaWithStatus(member, { q: "lobster" });
    expect(Date.now() - started).toBeLessThan(QUERY_EMBED_DEADLINE_MS + 1500);
    expect(hits.map((h) => h.caption)).toEqual(["Lobster rolls on the dock"]);
    expect(partial).toBe(true);
  });
});
