/**
 * What a member is told about an item the album could not process.
 *
 * The row keeps whatever the image or video tools threw (`Photo.error`): useful to whoever runs the album, and
 * nonsense to everybody else ("Input buffer contains unsupported image format"). A member is told in plain words
 * what happened and what to do next; an admin reads the same sentence with the tools' own words after it.
 */
export const FAILED_PLAIN = "The album could not read this file. Try sending it again, or tell whoever runs the album.";

/** The sentence for a member's eyes, and for an admin the tools' own words as well. */
export function failureMessage(error: string | null | undefined, admin: boolean): string {
  const raw = error?.trim();
  // A time-out is written by the album itself, in plain words already (see process-photo).
  if (raw && /^Processing took too long/.test(raw)) return admin ? raw : `${raw} Try sending it again, or tell whoever runs the album.`;
  return admin && raw ? `${FAILED_PLAIN} (${raw})` : FAILED_PLAIN;
}
