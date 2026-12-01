"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui";
import { askToInstall, heldInstallPrompt, onInstallPromptChange } from "./install-prompt";

/**
 * "Add the album to this phone's home screen": a real button where the browser offers to install (Chrome, Edge), and
 * the three steps for an iPhone or iPad, where Safari only does it from its Share menu. Nothing where the album is
 * already open as an installed app.
 */
export function InstallButton() {
  const offer = useSyncExternalStore(onInstallPromptChange, () => heldInstallPrompt() !== null, () => false);
  const [device, setDevice] = useState<"installed" | "ios" | "other" | null>(null);
  useEffect(() => {
    const standalone = window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    // Read once the page is in the browser: the server cannot know which device it is drawn for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDevice(standalone ? "installed" : ios ? "ios" : "other");
  }, []);

  if (device === "installed") return <p className="text-sm text-muted">The album is already on this device&apos;s home screen.</p>;
  if (offer)
    return (
      <Button type="button" onClick={() => void askToInstall()} data-testid="install-album">
        Add the album to this device&apos;s home screen
      </Button>
    );
  if (device === "ios")
    return (
      <ol className="list-decimal pl-6 space-y-1" data-testid="install-ios-steps">
        <li>In Safari, press the <b>Share</b> button (a square with an arrow pointing up).</li>
        <li>Scroll down and press <b>Add to Home Screen</b>.</li>
        <li>Press <b>Add</b>. The album now has its own icon, like an app.</li>
      </ol>
    );
  return null;
}
