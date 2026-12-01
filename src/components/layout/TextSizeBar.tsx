import { LargeTextToggle } from "./LargeTextToggle";

/**
 * A slim strip above the bar at the top of every page, holding only the "Bigger text" switch, where somebody who
 * needs it looks first. It used to be at the foot of the page, which on a gallery that keeps loading more photos is
 * never reached. Left out of print.
 */
export function TextSizeBar({ largeText }: { largeText: boolean }) {
  return (
    <div data-print="hide" className="bg-surface-alt border-b border-border">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 py-1 flex justify-end">
        <LargeTextToggle on={largeText} short />
      </div>
    </div>
  );
}
