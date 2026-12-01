/**
 * The browser's offer to install the album as an app (Chrome and Edge on Android and desktop fire
 * `beforeinstallprompt`; Safari never does). It can come before any page shows an Install button, so it is caught
 * as soon as the site loads (RegisterServiceWorker) and kept here until a button asks for it.
 */
export type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

let held: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();

export function catchInstallPrompt(): () => void {
  const onPrompt = (e: Event) => {
    // Kept for our own button, rather than the browser's mini-bar that an older member would not know to trust.
    e.preventDefault();
    held = e as InstallPromptEvent;
    listeners.forEach((l) => l());
  };
  const onInstalled = () => {
    held = null;
    listeners.forEach((l) => l());
  };
  window.addEventListener("beforeinstallprompt", onPrompt);
  window.addEventListener("appinstalled", onInstalled);
  return () => {
    window.removeEventListener("beforeinstallprompt", onPrompt);
    window.removeEventListener("appinstalled", onInstalled);
  };
}

export function heldInstallPrompt(): InstallPromptEvent | null {
  return held;
}

export function onInstallPromptChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Show the browser's install question; it can be asked only once per offer. */
export async function askToInstall(): Promise<boolean> {
  const e = held;
  if (!e) return false;
  held = null;
  await e.prompt();
  const choice = await e.userChoice;
  listeners.forEach((l) => l());
  return choice.outcome === "accepted";
}
