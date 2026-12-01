"use client";

import { useEffect } from "react";
import { catchInstallPrompt } from "./install-prompt";

/** Registers the offline/install service worker in production builds. */
export function RegisterServiceWorker() {
  // Every page, from the first: the browser's offer to install can come before any page shows an Install button.
  useEffect(() => catchInstallPrompt(), []);
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch((err) => console.warn("[pwa] service worker registration failed", err));
  }, []);
  return null;
}
