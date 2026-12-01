import { db } from "@/lib/db";
import { Card } from "@/components/ui";
import { InstallButton } from "./InstallButton";

/**
 * How to get the album on a phone. The Android app is not in the Play Store's search yet (it is in testing, reached
 * by an invitation), so the honest instruction is to ask whoever runs the album, by name for a member. Any phone
 * or computer can also keep the website on its home screen, which is offered where the browser can do it.
 */
export async function GetTheApp({ member }: { member: boolean }) {
  const admin = member
    ? await db.user.findFirst({ where: { role: "ADMIN", removingAt: null }, orderBy: { createdAt: "asc" }, select: { name: true, email: true } })
    : null;
  const who = admin ? admin.name?.trim() || admin.email.split("@")[0] : "whoever runs the album";
  return (
    <Card className="p-5 space-y-3" data-testid="get-the-app">
      <h2 className="font-display text-xl font-semibold">Get the album on your phone</h2>
      <p>
        <b>Android phone or tablet:</b> there is a Family Album app. It is not in the Play Store&apos;s search yet, so ask{" "}
        {who} to send you the invitation to it. Then open the app and press <b>Sign in</b>.
      </p>
      <p>
        <b>iPhone, iPad or any other device:</b> keep the website on your home screen, and it opens with one press like an
        app.
      </p>
      <InstallButton />
    </Card>
  );
}
