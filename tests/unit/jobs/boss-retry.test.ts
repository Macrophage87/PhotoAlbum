import { afterEach, describe, expect, it, vi } from "vitest";

/** A first start that fails (the database restarting at that moment) must not be what every later caller gets. */
const fake = vi.hoisted(() => ({ starts: 0, failFirst: true, stops: 0 }));
vi.mock("pg-boss", () => ({
  PgBoss: class {
    on() {}
    async start() {
      fake.starts++;
      if (fake.failFirst && fake.starts === 1) throw new Error("the database system is starting up");
    }
    async createQueue() {}
    async updateQueue() {}
    async stop() {
      fake.stops++;
    }
  },
}));

import { getBoss } from "@/lib/jobs/boss";

describe("starting the job queue", () => {
  afterEach(() => {
    delete (globalThis as { boss?: unknown }).boss;
  });

  it("tries again on the next call after a start that failed", async () => {
    await expect(getBoss()).rejects.toThrow(/starting up/);
    // The failed instance let go of its connections.
    expect(fake.stops).toBe(1);
    await new Promise((r) => setTimeout(r, 0));
    await expect(getBoss()).resolves.toBeTruthy();
    expect(fake.starts).toBe(2);
    // And keeps the one that started.
    await getBoss();
    expect(fake.starts).toBe(2);
  });
});
