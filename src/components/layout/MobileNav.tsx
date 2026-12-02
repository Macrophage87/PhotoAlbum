"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { SignInLink } from "./SignInLink";
import { SignOutButton } from "./SignOutButton";

/** `hint`: a line under the label, where the name alone may not say what the page is for. */
export type NavLink = { href: string; label: string; hint?: string };

/**
 * Collapsed navigation for narrow screens: a menu button that opens a panel of links.
 * The desktop link row is hidden below the `lg` breakpoint, and this component is hidden above it,
 * so each link exists exactly once at any viewport width.
 */
export function MobileNav({ links, signedIn, name, iconClassName = "" }: { links: NavLink[]; signedIn: boolean; name?: string | null; iconClassName?: string }) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const close = () => setOpen(false);
  const button = useRef<HTMLButtonElement>(null);

  // Arriving somewhere else by any route (Back, say, not only a link in here) closes the menu, as More does.
  const [at, setAt] = useState(pathname);
  if (at !== pathname) {
    setAt(pathname);
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [open]);

  return (
    <div className="lg:hidden">
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls="mobile-nav-panel"
        className="inline-flex h-12 min-w-12 items-center justify-center gap-1.5 px-2.5 [.large-text_&]:gap-1 [.large-text_&]:px-2 rounded-theme border border-border hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-testid="nav-menu"
      >
        <svg className={iconClassName} width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          {open ? (
            <path d="M6 6l12 12M18 6L6 18" />
          ) : (
            <path d="M4 7h16M4 12h16M4 17h16" />
          )}
        </svg>
        {open ? "Close" : "Menu"}
      </button>
      {open && (
        // The header is sticky, so the page scrolling does nothing for a panel taller than a short screen: it scrolls itself.
        <div id="mobile-nav-panel" className="absolute left-0 right-0 top-14 max-h-[calc(100vh-3.5rem)] supports-[height:100dvh]:max-h-[calc(100dvh-3.5rem)] overflow-y-auto overscroll-contain border-b border-border bg-surface shadow-lg">
          <nav className="mx-auto max-w-6xl px-4 py-2 flex flex-col text-base">
            {links.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                onClick={close}
                aria-current={pathname === l.href ? "page" : undefined}
                className={`px-3 py-2.5 rounded-theme hover:bg-surface-alt ${pathname === l.href ? "font-medium text-primary" : ""}`}
              >
                {l.label}
                {l.hint && <span className="block text-sm text-muted font-normal">{l.hint}</span>}
              </Link>
            ))}
            <div className="my-2 border-t border-border" />
            {signedIn ? (
              <div className="flex items-center justify-between gap-3 px-3 py-2">
                {/* The only way to the account page on a phone: the laptop's is at the head of More. */}
                <Link href="/account" onClick={close} className="min-w-0 rounded-theme hover:bg-surface-alt" data-testid="mobile-account">
                  <span className="block text-xs text-muted">Your account</span>
                  {name && <span className="block text-sm truncate">{name}</span>}
                </Link>
                {/* Asked about first, and kept apart from the account link so a near miss does not sign anybody out. */}
                <SignOutButton className="ml-6 px-3 py-1.5 rounded-theme border border-border hover:bg-surface-alt text-sm" />
              </div>
            ) : (
              <SignInLink onClick={close} className="mx-3 my-1 px-3 py-2 text-center rounded-theme bg-primary text-primary-fg" />
            )}
          </nav>
        </div>
      )}
    </div>
  );
}
