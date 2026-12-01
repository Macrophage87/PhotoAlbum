/**
 * A shared link that no longer opens anything: switched off, replaced by a newer one, or never right. The friend
 * holding it is not a member and cannot sign in, so "Not found … Back to trips" told them nothing they could use.
 */
export default function ShareLinkNotFound() {
  return (
    <main id="main" tabIndex={-1} className="flex-1 flex items-center justify-center p-10 text-center focus:outline-none">
      <div className="max-w-md">
        <h1 className="font-display text-3xl font-semibold">This link no longer works</h1>
        <p className="text-muted mt-3">
          Whoever shared it has switched it off or made a new one. Ask the person who sent it to you for the new link.
        </p>
      </div>
    </main>
  );
}
