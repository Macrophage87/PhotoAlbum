"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Button } from "@/components/ui";

/**
 * What the family sees when a page fails to render.
 *
 * Two audiences, and they want opposite things. Whoever is looking at photographs wants to know that nothing is
 * broken for good and what to press; whoever runs the album wants the one string that finds the real error.
 *
 * That string is the digest. When a server render throws, the browser is told only "Minified React error #441" —
 * React withholds the message on purpose, so that a stack trace from a server never reaches a stranger's phone —
 * and the real error, with the digest beside it, is written to the server's own log. Printing the digest here is
 * what turns "it broke" into a line somebody can actually search for.
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <main id="main" tabIndex={-1} className="flex-1 flex items-center justify-center p-10 text-center focus:outline-none">
      <div className="max-w-md space-y-4">
        <h1 className="font-display text-3xl font-semibold">Something went wrong</h1>
        <p className="text-muted">
          Nothing has been lost — this page could not be drawn, that is all. Try it again, and if it keeps happening,
          reload the page.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button onClick={reset}>Try again</Button>
          <Button variant="secondary" onClick={() => window.location.reload()}>
            Reload the page
          </Button>
        </div>
        <p className="text-muted">
          Still stuck? <Link href="/note" className="text-primary underline underline-offset-2">Send the family a note</Link> to say what you were doing.
        </p>
        {/* For whoever runs the album, out of the way: the reference finds the real error in the server's log, and a
            client-side failure (no reference) has only its own message to go on. */}
        {(error.digest || error.message) && (
          <details className="text-sm text-muted">
            <summary className="cursor-pointer select-none w-fit mx-auto">Details for whoever runs the album</summary>
            {error.digest ? (
              <p className="mt-2">
                Reference:{" "}
                <code className="font-mono text-text" data-testid="error-digest">
                  {error.digest}
                </code>
              </p>
            ) : (
              <p className="mt-2 break-words">{error.message}</p>
            )}
          </details>
        )}
      </div>
    </main>
  );
}
