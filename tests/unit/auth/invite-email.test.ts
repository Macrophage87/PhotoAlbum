import { describe, expect, it } from "vitest";
import { inviteEmail } from "@/lib/auth/email";

describe("the invitation email", () => {
  it("shows the inviter's name as typed, never as markup", () => {
    const mail = inviteEmail("kid@example.com", "https://album.test/invite?t=a&b", "Tom & Ann <Cieply>");
    expect(mail.html).toContain("Tom &amp; Ann &lt;Cieply&gt; invited you");
    expect(mail.html).toContain(`href="https://album.test/invite?t=a&amp;b"`);
    expect(mail.text).toContain("Tom & Ann <Cieply> invited you");
  });
});
