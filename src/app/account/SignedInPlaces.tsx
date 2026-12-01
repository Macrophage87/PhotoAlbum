import { ConfirmSubmitButton } from "@/components/ui";
import { db } from "@/lib/db";
import { listPhones } from "@/lib/auth/phones";
import { howLongAgo, listSessions } from "@/lib/auth/sessions";

type Action = (fd: FormData) => Promise<void>;

/**
 * Every place a member is signed in, browsers and phones, with a way to end each one: on Your account for the member
 * themselves, and on the Admin page for anyone. `who` is how the lines speak of the member ("you", or their name).
 */
export async function SignedInPlaces({
  userId,
  currentId,
  who,
  signOutBrowser,
  signOutPhone,
}: {
  userId: string;
  /** The browser asking, marked "this browser". */
  currentId?: string | null;
  who: "you" | string;
  signOutBrowser: Action;
  signOutPhone: Action;
}) {
  const [browsers, phones] = await Promise.all([listSessions(db, userId, currentId), listPhones(db, userId)]);
  const day = new Intl.DateTimeFormat("en", { dateStyle: "medium" });
  const own = who === "you";
  return (
    <div className="space-y-4">
      <div>
        <h3 className="font-semibold">Phones with the album&rsquo;s app</h3>
        {phones.length === 0 ? (
          <p className="text-sm text-muted mt-1">{own ? "None yet. Open the Family Album app on your phone and choose Sign in." : "None."}</p>
        ) : (
          <ul className="divide-y divide-border">
            {phones.map((phone) => (
              <li key={phone.id} className="py-3 space-y-2">
                <div>
                  <div className="font-medium">{phone.name}</div>
                  <div className="text-sm text-muted">Last used {howLongAgo(phone.lastUsedAt)} · connected {day.format(phone.createdAt)}</div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <form action={signOutPhone}>
                    <input type="hidden" name="id" value={phone.id} />
                    <ConfirmSubmitButton variant="secondary" size="sm" confirmMessage={`Sign the app on ${phone.name} out of the album?`}>Sign out the app</ConfirmSubmitButton>
                  </form>
                  <form action={signOutPhone}>
                    <input type="hidden" name="id" value={phone.id} />
                    <input type="hidden" name="browser" value="1" />
                    <ConfirmSubmitButton variant="danger" size="sm" confirmMessage={`${phone.name} is lost? This signs out the app on it and the album's website in its web browser. If the album cannot tell which browser is on it, ${own ? "every other browser you are signed in on is" : `every browser ${who} is signed in on is`} signed out too.`}>Lost: sign out the app and its browser</ConfirmSubmitButton>
                  </form>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h3 className="font-semibold">Web browsers</h3>
        {browsers.length === 0 ? (
          <p className="text-sm text-muted mt-1">None.</p>
        ) : (
          <ul className="divide-y divide-border">
            {browsers.map((b) => (
              <li key={b.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-medium">{b.name}{b.thisBrowser && <span className="text-muted font-normal"> (this one)</span>}</div>
                  <div className="text-sm text-muted">Last used {howLongAgo(b.lastUsedAt)} · signed in {day.format(b.createdAt)}</div>
                </div>
                <form action={signOutBrowser}>
                  <input type="hidden" name="id" value={b.id} />
                  <ConfirmSubmitButton variant="secondary" size="sm" confirmMessage={b.thisBrowser ? "Sign out of this browser?" : own ? `Sign out of ${b.name}?` : `Sign ${who} out of ${b.name}?`}>Sign out</ConfirmSubmitButton>
                </form>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
