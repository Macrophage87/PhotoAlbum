import { describe, expect, it } from "vitest";
import { FAILED_PLAIN, failureMessage } from "@/lib/photos/failure";

describe("what a member is told about a file the album could not read", () => {
  it("gives a member plain words and a next step, never the tools' own error", () => {
    const said = failureMessage("Input buffer contains unsupported image format", false);
    expect(said).toBe(FAILED_PLAIN);
    expect(said).not.toContain("buffer");
    expect(failureMessage(null, false)).toBe(FAILED_PLAIN);
  });

  it("gives an admin the same words with the tools' error after them", () => {
    expect(failureMessage("Input buffer contains unsupported image format", true)).toBe(`${FAILED_PLAIN} (Input buffer contains unsupported image format)`);
    expect(failureMessage(null, true)).toBe(FAILED_PLAIN);
  });

  it("keeps the album's own plain sentence about a time-out", () => {
    expect(failureMessage("Processing took too long and was stopped.", false)).toMatch(/^Processing took too long and was stopped\. Try sending it again/);
  });
});
