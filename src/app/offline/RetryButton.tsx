"use client";

/**
 * The service worker shows this page at the address that failed, so loading it again tries that page again: the
 * one the member was opening, not the front page.
 */
export function RetryButton() {
  return (
    <button type="button" onClick={() => window.location.reload()} className="inline-block mt-2 px-4 py-2 rounded-theme bg-primary text-primary-fg">
      Try again
    </button>
  );
}
