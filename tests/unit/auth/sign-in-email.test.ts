import { describe, expect, it } from "vitest";
import { magicLinkEmail } from "@/lib/auth/email";

describe("the sign-in email", () => {
  it("says, beside the code, never to read it out or send it to anyone", () => {
    const mail = magicLinkEmail("gran@example.com", "https://album.test/auth/verify?token=x", "012345");
    expect(mail.subject).toBe("Your sign-in code is 012 345");
    for (const part of [mail.text, mail.html]) {
      expect(part).toContain("012 345");
      expect(part).toContain("Never read this code out or send it to anyone.");
      expect(part).toContain("Nobody from the album will ever ask you for it");
    }
  });

  it("has no such warning when there is no code", () => {
    const mail = magicLinkEmail("gran@example.com", "https://album.test/auth/verify?token=x");
    expect(mail.text).not.toContain("Never read this code");
  });
});
