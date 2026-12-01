import Link from "next/link";
import { LargeTextToggle } from "./LargeTextToggle";

/**
 * The foot of every page: the way anybody looking at the album, family or not, can write to the family. The note
 * page records where they came from by itself (the Referer), so the link carries nothing.
 */
export function SiteFooter({ largeText = false }: { largeText?: boolean }) {
  return (
    <footer className="border-t border-border mt-auto">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 py-6 text-sm text-muted flex flex-col items-center gap-4">
        <LargeTextToggle on={largeText} />
        <Link href="/note" prefetch={false} className="underline underline-offset-2 hover:text-text" data-testid="footer-note">
          Send the family a note
        </Link>
        {/* Open to anybody, signed in or not: a visitor on a shared link reads what the album does with what they see and send. */}
        <Link href="/privacy" prefetch={false} className="underline underline-offset-2 hover:text-text" data-testid="footer-privacy">
          Privacy
        </Link>
      </div>
    </footer>
  );
}
