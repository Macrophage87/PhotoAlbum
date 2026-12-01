import { GetTheApp } from "@/components/pwa/GetTheApp";
import { getViewer, requireUser } from "@/lib/auth/viewer";
import { AppShell, Container } from "@/components/layout/AppShell";
import { Button, Card, Input, Label } from "@/components/ui";
import { db } from "@/lib/db";
import { changeWeeklyDigest, updateMyName } from "./actions";
import { SignInsCard } from "./SignInsCard";
import { LargeTextToggle } from "@/components/layout/LargeTextToggle";
import { YourThings } from "@/components/account/YourThings";

export const metadata = { title: "Your account" };

export default async function AccountPage({ searchParams }: PageProps<"/account">) {
  const me = await requireUser("/account");
  const viewer = await getViewer();
  const sp = await searchParams;
  const digest = Boolean((await db.user.findUnique({ where: { id: me.id }, select: { weeklyDigest: true } }))?.weeklyDigest);
  return (
    <AppShell viewer={viewer}>
      <Container className="py-10 max-w-xl space-y-6">
        <div>
          <h1 className="font-display text-3xl font-semibold">Your account</h1>
          <p className="text-muted mt-1">Signed in as {me.email}.</p>
        </div>
        <Card className="p-5 space-y-3">
          <div>
            <h2 className="font-display text-xl font-semibold">Easier reading</h2>
            <p className="text-sm text-muted mt-1">Bigger text and darker grey words on every page, on every computer and phone you sign in on. The same switch, “Bigger text”, is at the top of every page.</p>
          </div>
          <LargeTextToggle on={Boolean(viewer.user?.largeText)} />
        </Card>
        {sp.saved && <p role="status" className="text-sm rounded-theme bg-emerald-50 border border-emerald-200 text-emerald-900 p-3">Saved.</p>}
        <Card className="p-5">
          <form action={async (fd) => { "use server"; await updateMyName(fd); const { redirect } = await import("next/navigation"); redirect("/account?saved=1"); }} className="space-y-3">
            <div>
              <Label htmlFor="name">Your name</Label>
              <Input id="name" name="name" defaultValue={me.name ?? ""} placeholder="Grandma Jo" maxLength={80} />
              <p className="text-xs text-muted mt-1">Shown to family members next to what you upload, and in the uploader filters. Left empty, the album uses “{me.email.split("@")[0]}”.</p>
            </div>
            <Button type="submit" size="sm">Save</Button>
          </form>
        </Card>
        <Card className="p-5 space-y-3">
          <div>
            <h2 className="font-display text-xl font-semibold">A weekly email of what&rsquo;s new</h2>
            <p className="text-sm text-muted mt-1">Once a week, a short email to {me.email} with what the family added: new trips, collections and photos, a few pictures, and a link to the album. Nothing is sent in a week with nothing new.</p>
            <p className="text-sm mt-2" role="status">{digest ? "On: you get the weekly email." : "Off: you do not get the weekly email."}</p>
          </div>
          <form action={changeWeeklyDigest}>
            <input type="hidden" name="on" value={digest ? "0" : "1"} />
            <Button type="submit" size="sm" variant={digest ? "secondary" : undefined}>{digest ? "Stop the weekly email" : "Send me the weekly email"}</Button>
          </form>
        </Card>
        <GetTheApp member />
        <SignInsCard userId={me.id} signedOut={Boolean(sp.signedOut)} lost={sp.lost === "1" || sp.lost === "all" ? sp.lost : undefined} />
        <YourThings userId={me.id} notice={typeof sp.leave === "string" ? sp.leave : undefined} />
      </Container>
    </AppShell>
  );
}
