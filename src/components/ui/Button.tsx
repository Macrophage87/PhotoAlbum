import type { ButtonHTMLAttributes, AnchorHTMLAttributes, ReactNode, Ref } from "react";
import Link from "next/link";

type Variant = "primary" | "secondary" | "ghost" | "ghostOnDark" | "danger";
type Size = "sm" | "md" | "lg";

// The focus ring is drawn for every control at once, in globals.css (`:focus-visible`), strong enough to see in every theme.
const base =
  "inline-flex items-center justify-center gap-2 font-medium rounded-theme transition-colors text-center disabled:opacity-50 disabled:pointer-events-none";
const variants: Record<Variant, string> = {
  // Darker on hover, never paler: fading the colour took the white label under 4.5:1 in some themes.
  primary: "bg-primary text-primary-fg hover:bg-primary-strong",
  // Outlined in the control border (3:1 on every surface), so it reads as a button and not as loose words.
  secondary: "bg-surface text-text border border-control hover:bg-surface-alt",
  ghost: "text-text hover:bg-surface-alt",
  // The ghost for the lightbox's black panel, where the page's dark ink would all but vanish; its focus ring is white.
  ghostOnDark: "text-white/85 hover:text-white hover:bg-white/10 [--focus-ring:#ffffff] [--focus-band:#000000]",
  danger: "bg-red-700 text-white hover:bg-red-800",
};
// Minimum heights, not fixed ones, so a label that wraps (bigger text, a narrow phone) makes the button taller rather
// than spilling out of it. Every size is at least 44px tall on a touch screen; `sm` is 40px under a mouse.
const sizes: Record<Size, string> = {
  sm: "min-h-10 pointer-coarse:min-h-11 px-3 py-1.5 text-sm",
  md: "min-h-11 px-4 py-2 text-sm",
  lg: "min-h-12 px-6 py-2.5 text-base",
};

export function buttonClasses(variant: Variant = "primary", size: Size = "md", extra = "") {
  return `${base} ${variants[variant]} ${sizes[size]} ${extra}`;
}

/**
 * `pressed` makes it an on/off switch: screen readers hear "on" or "off" (`aria-pressed`), and switched on it shows a
 * tick and bold words as well as the theme's colour, so the state is never told by colour alone.
 */
export function Button({
  variant = "primary",
  size = "md",
  className = "",
  pressed,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size; ref?: Ref<HTMLButtonElement>; pressed?: boolean }) {
  return (
    <button className={buttonClasses(variant, size, className)} aria-pressed={pressed} {...props}>
      {pressed && <span aria-hidden="true">✓</span>}
      {children}
    </button>
  );
}

export function ButtonLink({
  variant = "primary",
  size = "md",
  className = "",
  href,
  children,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & { variant?: Variant; size?: Size; href: string; children: ReactNode }) {
  return (
    <Link href={href} className={buttonClasses(variant, size, className)} {...props}>
      {children}
    </Link>
  );
}
