import { ConfirmSubmitButton } from "@/components/ui";
import { db } from "@/lib/db";
import { currentSessionId } from "@/lib/auth/session";
import { SignedInPlaces } from "@/app/account/SignedInPlaces";
import { adminSignOutBrowser, adminSignOutEverywhere, adminSignOutPhone } from "@/app/account/sign-in-actions";

/**
 * One member's phones and browsers on the Admin page, folded away until opened: for the call that says "my phone
 * is gone", when the member cannot sign in anywhere else to do it themselves.
 */
export async function MemberSignIns({ userId, label, isMe }: { userId: string; label: string; isMe: boolean }) {
  const [phones, browsers] = await Promise.all([db.deviceToken.count({ where: { userId } }), db.session.count({ where: { userId, expiresAt: { gt: new Date() } } })]);
  return (
    <details className="w-full">
      <summary className="cursor-pointer text-sm py-1">
        Signed in on {phones} phone{phones === 1 ? "" : "s"} and {browsers} web browser{browsers === 1 ? "" : "s"}
      </summary>
      <div className="pt-3 space-y-4">
        <SignedInPlaces
          userId={userId}
          currentId={isMe ? await currentSessionId() : null}
          who={isMe ? "you" : label}
          signOutBrowser={adminSignOutBrowser.bind(null, userId)}
          signOutPhone={adminSignOutPhone.bind(null, userId)}
        />
        {phones + browsers > 0 && (
          <form action={adminSignOutEverywhere.bind(null, userId)}>
            <ConfirmSubmitButton variant="danger" size="sm" confirmMessage={isMe ? "Sign yourself out of every phone and every other browser?" : `Sign ${label} out of every phone and every browser? They can sign in again with an emailed link.`}>
              {isMe ? "Sign me out everywhere else" : `Sign ${label} out everywhere`}
            </ConfirmSubmitButton>
          </form>
        )}
      </div>
    </details>
  );
}
