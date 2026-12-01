import type { Viewer } from "@/lib/auth/viewer";
import { SignInLink } from "./SignInLink";

export function UserMenu({ viewer }: { viewer: Viewer }) {
  if (viewer.kind !== "user") {
    return <SignInLink className="ml-2 px-3 py-1.5 rounded-theme bg-primary text-primary-fg whitespace-nowrap" />;
  }
  // Signed in: who it is, the account page and Sign out are all in "More" beside this (the phone's Menu on a phone).
  return null;
}
