"use client";

/**
 * Sign out, asked about first: on a family member's own phone or computer there is seldom a reason to, and getting
 * back in means a new email. Posts to /auth/signout like the plain form it replaces.
 */
export const SIGN_OUT_CONFIRM = "Sign out of the album on this phone or computer?\n\nTo get back in you will need a new email from the album.";

export function SignOutButton({ className = "" }: { className?: string }) {
  return (
    <form
      action="/auth/signout"
      method="post"
      onSubmit={(e) => {
        if (typeof window.confirm === "function" && !window.confirm(SIGN_OUT_CONFIRM)) e.preventDefault();
      }}
    >
      <button type="submit" className={className}>
        Sign out
      </button>
    </form>
  );
}
