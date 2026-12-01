import { describe, expect, it } from "vitest";
import { smtpRequiresTls } from "@/lib/auth/email";

describe("mail that starts in the clear", () => {
  it("must switch to TLS for any relay across a network, unless the setting says otherwise", () => {
    expect(smtpRequiresTls("smtp.gmail.com", undefined)).toBe(true);
    expect(smtpRequiresTls("email-smtp.us-east-1.amazonaws.com", undefined)).toBe(true);
    expect(smtpRequiresTls("203.0.113.5", undefined)).toBe(true);
    expect(smtpRequiresTls("smtp.gmail.com", false)).toBe(false);
  });

  it("leaves a relay on this machine or this compose network alone, unless told to insist", () => {
    expect(smtpRequiresTls("localhost", undefined)).toBe(false);
    expect(smtpRequiresTls("127.0.0.1", undefined)).toBe(false);
    expect(smtpRequiresTls("[::1]", undefined)).toBe(false);
    expect(smtpRequiresTls("mailpit", undefined)).toBe(false);
    expect(smtpRequiresTls("mailpit", true)).toBe(true);
  });
});
