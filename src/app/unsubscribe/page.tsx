import { getViewer } from "@/lib/auth/viewer";
import { AppShell, Container } from "@/components/layout/AppShell";
import { Button, Card } from "@/components/ui";
import { unsubscribeGood } from "@/lib/digest/token";

export const metadata = { title: "Stop the weekly email", robots: { index: false, follow: false } };

/**
 * Where the link at the foot of the weekly email opens, signed in or not. Opening it changes nothing, because
 * programs that check links open them too; the one button does it.
 */
export default async function UnsubscribePage({ searchParams }: PageProps<"/unsubscribe">) {
  const viewer = await getViewer();
  const sp = await searchParams;
  const u = typeof sp.u === "string" ? sp.u : null;
  const t = typeof sp.t === "string" ? sp.t : null;
  const good = await unsubscribeGood(u, t);
  return (
    <AppShell viewer={viewer}>
      <Container className="py-10 max-w-xl">
        <Card className="p-6 space-y-4">
          <h1 className="font-display text-2xl font-semibold">The weekly email</h1>
          {sp.done ? (
            <p role="status">Done. The album will not send you the weekly email any more. You can turn it on again on your account page.</p>
          ) : good ? (
            <>
              <p>Press the button and the album stops sending you its weekly email of what&rsquo;s new.</p>
              <form method="post" action={`/api/digest/unsubscribe?${new URLSearchParams({ u: u!, t: t! })}`}>
                <input type="hidden" name="from" value="page" />
                <Button type="submit">Stop the weekly email</Button>
              </form>
            </>
          ) : (
            <p>This link is not complete. Open it again from the email, or sign in and turn the weekly email off on your account page.</p>
          )}
        </Card>
      </Container>
    </AppShell>
  );
}
