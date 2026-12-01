import { afterEach, describe, expect, it, vi } from "vitest";

/** The floor of free space uploads are refused below, under each MIN_FREE_DISK_MB setting. */
async function floorWith(setting: string | undefined) {
  vi.resetModules();
  if (setting === undefined) delete process.env.MIN_FREE_DISK_MB;
  else process.env.MIN_FREE_DISK_MB = setting;
  return (await import("@/lib/health/status")).freeSpaceFloor;
}

const MB = 1024 ** 2;
const GB = 1024 ** 3;

describe("the free space the album keeps for itself", () => {
  const saved = process.env.MIN_FREE_DISK_MB;
  afterEach(() => {
    if (saved === undefined) delete process.env.MIN_FREE_DISK_MB;
    else process.env.MIN_FREE_DISK_MB = saved;
  });

  it("is 2 GB, or 5% of a disk large enough for that to be more, when nothing is set", async () => {
    for (const unset of [undefined, ""]) {
      const floor = await floorWith(unset);
      expect(floor(40 * GB)).toBe(2048 * MB);
      expect(floor(200 * GB)).toBe(10 * GB);
      expect(floor(null)).toBe(2048 * MB);
    }
  });

  it("is exactly what MIN_FREE_DISK_MB says once it is set, with no percentage on top", async () => {
    const floor = await floorWith("3000");
    expect(floor(200 * GB)).toBe(3000 * MB);
    expect(floor(null)).toBe(3000 * MB);
  });

  it("can be turned off with 0", async () => {
    const floor = await floorWith("0");
    expect(floor(200 * GB)).toBe(0);
  });
});
