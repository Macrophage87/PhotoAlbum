"use client";

import { useTransition } from "react";
import { setLargeText } from "@/app/reading/actions";

/**
 * The switch for larger text and stronger contrast, at the top of every page (TextSizeBar) and on the account page. It
 * says what it will do, in words, rather than being an icon somebody has to guess at. `short` is the one-line form for
 * the strip at the top of the page. The choice is remembered: on a member's account, and in this browser.
 */
export function LargeTextToggle({ on, short = false }: { on: boolean; short?: boolean }) {
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      onClick={() => start(() => setLargeText(!on))}
      disabled={pending}
      aria-pressed={on}
      className={`inline-flex min-h-11 items-center gap-2 rounded-theme border border-control bg-surface ${short ? "px-3 py-1.5" : "px-4 py-2"} font-medium text-text hover:bg-surface-alt disabled:opacity-60`}
      data-testid={short ? "large-text-toggle-top" : "large-text-toggle"}
    >
      <span aria-hidden="true" className="font-display font-bold">
        {short && on ? "✓" : on ? "A" : "A+"}
      </span>
      {/* The short one keeps its name and says "on" by its tick and aria-pressed; the long one says what it will do. */}
      {pending ? "Changing…" : short ? "Bigger text" : on ? "Use the usual text size" : "Make the text bigger and clearer"}
    </button>
  );
}
