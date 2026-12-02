/**
 * GPX and FIT files are parsed from memory, as a whole object tree, so they are held to this: a real ride or walk is a
 * few megabytes, and a 200 MB GPX would be gigabytes once parsed. Google Timeline exports are streamed instead, and
 * may be as big as MAX_IMPORT_BYTES.
 */
export const MAX_PARSED_TRACK_BYTES = 50 * 1024 * 1024;

/** The longest name a track or its activity is given from a file: what the edit forms allow. */
export const MAX_TRACK_NAME = 120;

/** A file's name for its track, trimmed to what the forms allow; never empty. */
export function trackName(name: string | null | undefined, fallback = "Route"): string {
  const t = (name ?? "").replace(/\s+/g, " ").trim();
  if (!t) return fallback;
  return t.length > MAX_TRACK_NAME ? `${t.slice(0, MAX_TRACK_NAME - 1).trimEnd()}…` : t;
}
