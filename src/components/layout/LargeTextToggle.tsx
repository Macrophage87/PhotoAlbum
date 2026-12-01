"use client";

import { useTransition } from "react";
import { setLargeText } from "@/app/reading/actions";
import { Button } from "@/components/ui/Button";

/**
 * The switch for larger text and stronger contrast, at the top of every page (TextSizeBar) and on the account page. It
 * says what it will do, in words, rather than being an icon somebody has to guess at. `short` is the one-line form for
 * the strip at the top of the page. The choice is remembered: on a member's account, and in this browser.
 */
export function LargeTextToggle({ on, short = false }: { on: boolean; short?: boolean }) {
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant="secondary"
      onClick={() => start(() => setLargeText(!on))}
      disabled={pending}
      // The short one keeps its name and says "on" by Button's tick and aria-pressed; the long one says what it will do.
      pressed={short ? on : undefined}
      aria-pressed={on}
      data-testid={short ? "large-text-toggle-top" : "large-text-toggle"}
    >
      {!(short && on) && (
        <span aria-hidden="true" className="font-display font-bold">
          {on ? "A" : "A+"}
        </span>
      )}
      {pending ? "Changing…" : short ? "Bigger text" : on ? "Use the usual text size" : "Make the text bigger and clearer"}
    </Button>
  );
}
