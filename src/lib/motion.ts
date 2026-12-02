/**
 * Whether this person has asked their phone or computer for less motion ("Reduce motion" on an iPhone or a Mac,
 * "Remove animations" on Android, "Show animations" off on Windows). Common after a stroke or with inner-ear
 * trouble. globals.css stills the page's own fades and zooms; scripts that move things ask here. False on the server.
 */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** How to scroll to something: smoothly, unless less motion was asked for. */
export function scrollBehaviour(): ScrollBehavior {
  return prefersReducedMotion() ? "auto" : "smooth";
}

/** Calls `onChange` whenever that setting is changed; for `useSyncExternalStore`, with `prefersReducedMotion`. */
export function subscribeReducedMotion(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const query = window.matchMedia("(prefers-reduced-motion: reduce)");
  query.addEventListener?.("change", onChange);
  return () => query.removeEventListener?.("change", onChange);
}
