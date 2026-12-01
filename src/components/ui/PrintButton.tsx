"use client";

import { Button } from "./Button";

/**
 * Prints what is on screen. The print styles in globals.css leave out the bar at the top, buttons and forms, so the
 * paper carries the photo and its words, black on white.
 */
export function PrintButton({ label = "Print this photo", className = "" }: { label?: string; className?: string }) {
  return (
    <Button type="button" variant="secondary" size="sm" className={className} onClick={() => window.print()} data-testid="print">
      {label}
    </Button>
  );
}
