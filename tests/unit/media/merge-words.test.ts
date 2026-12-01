import { describe, expect, it } from "vitest";
import { mergedLine } from "@/lib/media/merge-words";

describe("what an upload folded into the same picture is called", () => {
  it("names the date and place it added, and says no more than is true", () => {
    expect(mergedLine(["date", "place", "camera", "original"])).toBe("Already in the album. Added its date and place.");
    expect(mergedLine(["date"])).toBe("Already in the album. Added its date.");
    expect(mergedLine(["place", "name"])).toBe("Already in the album. Added its place.");
    expect(mergedLine(["camera"])).toBe("Already in the album. Added its details.");
    expect(mergedLine([])).toBe("Already in the album.");
  });
});
