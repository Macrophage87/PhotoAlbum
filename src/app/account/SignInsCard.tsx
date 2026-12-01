import { Card, ConfirmSubmitButton } from "@/components/ui";
import { currentSessionId } from "@/lib/auth/session";
import { SignedInPlaces } from "./SignedInPlaces";
import { signOutMyBrowser, signOutMyOtherPlaces, signOutMyPhone } from "./sign-in-actions";

/** Your account's list of where you are signed in, with "Sign out everywhere else". */
export async function SignInsCard({ userId, signedOut, lost }: { userId: string; signedOut?: boolean; lost?: "1" | "all" }) {
  return (
    <Card className="p-5 space-y-4">
      <div>
        <h2 className="font-display text-xl font-semibold">Where you are signed in</h2>
        <p className="text-sm text-muted mt-1">Every phone and web browser signed in as you. If one is lost or no longer yours, sign it out here; the others carry on.</p>
      </div>
      {signedOut && <p role="status" className="text-sm rounded-theme bg-emerald-50 border border-emerald-200 text-emerald-900 p-3">Done. You are now signed in only on this browser.</p>}
      {lost === "1" && <p role="status" className="text-sm rounded-theme bg-emerald-50 border border-emerald-200 text-emerald-900 p-3">Done. The app on that phone and the web browser on it are signed out.</p>}
      {lost === "all" && <p role="status" className="text-sm rounded-theme bg-emerald-50 border border-emerald-200 text-emerald-900 p-3">Done. The app on that phone is signed out. The album could not tell which web browser was on it, so every other web browser signed in as you is signed out too. You stay signed in here.</p>}
      <SignedInPlaces userId={userId} currentId={await currentSessionId()} who="you" signOutBrowser={signOutMyBrowser} signOutPhone={signOutMyPhone} />
      <form action={signOutMyOtherPlaces}>
        <ConfirmSubmitButton variant="danger" confirmMessage="Sign out of every phone and every other browser? You stay signed in here, and can sign in again anywhere with an emailed link.">Sign out everywhere else</ConfirmSubmitButton>
      </form>
      <p className="text-sm text-muted">This signs out every phone and every other web browser. You stay signed in here.</p>
    </Card>
  );
}
