"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/** A link in the bar that says, to a screen reader as well as by its look, when it is the page you are on. */
export function BarLink({ href, className = "", children, testId }: { href: string; className?: string; children: ReactNode; testId?: string }) {
  const pathname = usePathname();
  const here = pathname === href;
  return (
    <Link href={href} aria-current={here ? "page" : undefined} className={className} data-testid={testId}>
      {children}
    </Link>
  );
}
