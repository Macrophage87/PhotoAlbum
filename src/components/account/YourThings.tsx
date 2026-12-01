import { buttonClasses, Card, ConfirmSubmitButton } from "@/components/ui";
import { leaveRequestOf } from "@/lib/account/leave";
import { askToLeave, stayAfterAll } from "@/app/account/your-things-actions";

const day = new Intl.DateTimeFormat("en", { dateStyle: "long" });

/**
 * Your account's "Your things": take a copy of everything you added, and ask to leave the album. In a file of its own
 * so the account page only places it.
 */
export async function YourThings({ userId, notice }: { userId: string; /** `?leave=` on the page: "sent" after asking, "choose" when nothing was chosen. */ notice?: string }) {
  const asked = await leaveRequestOf(userId);
  return (
    <>
      <Card className="p-5 space-y-3" data-testid="your-things-download">
        <div>
          <h2 className="font-display text-xl font-semibold">Download everything you added</h2>
          <p className="text-muted mt-1">One zip file with every photo and video you added (as you added them), your recorded routes, and a list of your trips, comments and favourites. A big album can take a while.</p>
        </div>
        {/* A plain link, not the app's own navigation: it is a file to save, not a page. */}
        <a href="/api/account/download" download className={buttonClasses("secondary", "md", "w-full sm:w-auto min-h-12")} data-testid="download-my-things">
          Download my things
        </a>
      </Card>
      <Card className="p-5 space-y-3" id="leave" data-testid="your-things-leave">
        <div>
          <h2 className="font-display text-xl font-semibold">Leave the album</h2>
          <p className="text-muted mt-1">An admin will remove your account. Your comments stay, marked &ldquo;a former member&rdquo;. You may want to download your things first.</p>
        </div>
        {asked ? (
          <div className="space-y-3">
            <p role="status" className="rounded-theme bg-emerald-50 border border-emerald-200 text-emerald-900 p-3">
              You asked to leave on {day.format(asked.createdAt)}. The admins have been told. Your photos and routes will be {asked.keepUploads ? "kept in the album" : "removed"}.
            </p>
            <form action={stayAfterAll}>
              <ConfirmSubmitButton variant="secondary" className="w-full sm:w-auto min-h-12" confirmMessage="Stay in the album after all?">
                I want to stay after all
              </ConfirmSubmitButton>
            </form>
          </div>
        ) : (
          <form action={askToLeave} className="space-y-3">
            <fieldset className="space-y-2">
              <legend className="font-medium">What should happen to the photos, videos and routes you added?</legend>
              <label className="flex items-start gap-3 min-h-12 p-3 rounded-theme border border-border">
                <input type="radio" name="uploads" value="keep" className="mt-1 h-5 w-5" required />
                <span><strong>Keep them in the album</strong> for the family. They will be shown under an admin&apos;s name.</span>
              </label>
              <label className="flex items-start gap-3 min-h-12 p-3 rounded-theme border border-border">
                <input type="radio" name="uploads" value="remove" className="mt-1 h-5 w-5" required />
                <span><strong>Remove them</strong> from the album. Backups keep them for a while, as the Privacy page says.</span>
              </label>
            </fieldset>
            {notice === "choose" && <p role="alert" className="text-red-700">Choose what should happen to your photos first.</p>}
            <ConfirmSubmitButton variant="danger" className="w-full sm:w-auto min-h-12" confirmMessage="Ask the admins to remove you from the album?">
              Ask to leave the album
            </ConfirmSubmitButton>
          </form>
        )}
      </Card>
    </>
  );
}
