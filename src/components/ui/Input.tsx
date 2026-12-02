import type { InputHTMLAttributes, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";

// Outlined in the control border (3:1 on every surface), so the box can be seen on a white card. At least 44px tall, and
// the focus ring is the site-wide one (globals.css).
const field =
  "w-full min-h-11 px-3 py-2 rounded-theme border border-control bg-surface text-text placeholder:text-muted";
/**
 * A date or time field is drawn by the browser, and it picks its colours from `color-scheme` rather than from ours.
 * The album is a light page, so say so: without it a browser in dark mode renders the calendar, and the text in the
 * field, near-black on its own near-black background.
 */
const nativePicker = "[color-scheme:light]";

export function Input({ className = "", type, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  const dated = type === "date" || type === "datetime-local" || type === "time" || type === "month" || type === "week";
  return <input type={type} className={`${field} ${dated ? nativePicker : ""} ${className}`} {...props} />;
}

export function Select({ className = "", ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={`${field} ${className}`} {...props} />;
}

export function Textarea({ className = "", ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={`${field} ${className}`} {...props} />;
}

export function Label({ children, htmlFor, className = "" }: { children: React.ReactNode; htmlFor?: string; className?: string }) {
  return (
    <label htmlFor={htmlFor} className={`block text-sm font-medium text-text mb-1 ${className}`}>
      {children}
    </label>
  );
}

/** Announced as it appears; give it an `id` and point the field's `aria-describedby` at it. */
export function FieldError({ children, id }: { children?: string | null; id?: string }) {
  if (!children) return null;
  return <p id={id} role="alert" className="text-sm text-red-700 mt-1">{children}</p>;
}
