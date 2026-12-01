"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export type Tab = { href: string; label: string; exact?: boolean };

export function TripTabs({ tabs }: { tabs: Tab[] }) {
  const pathname = usePathname();
  return (
    // Wrapping onto a second line on a narrow screen rather than scrolling sideways, a gesture few people find: every
    // tab is in sight.
    <nav data-testid="trip-tabs" aria-label="This trip" className="mx-auto max-w-6xl px-4 sm:px-6 mt-4 border-b border-border">
      <ul className="flex flex-wrap gap-x-1 -mb-px">
        {tabs.map((t) => {
          const active = t.exact ? pathname === t.href : pathname === t.href || pathname.startsWith(t.href + "/");
          return (
            <li key={t.href}>
              <Link href={t.href} aria-current={active ? "page" : undefined} className={`inline-block px-3 py-2.5 text-sm border-b-2 transition-colors ${active ? "border-primary text-primary font-medium" : "border-transparent text-muted hover:text-text"}`}>
                {t.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
