import { handWrittenDescription } from "@/lib/annotation/members-only";

/**
 * The arranging of a trip or a collection — its words, its days, its cover, its address, what is in it and in what
 * order, and its deletion — shared by the website's settings pages (trips/[slug]/actions.ts, collections/actions.ts)
 * and the phone app's /api/v1/album/arrange routes, so both keep to exactly the same rules.
 */

/** Something the member asked for that the album will not do, with the status an API answers it with. */
export class ArrangeError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** A description saved by hand, as stored; see `handWrittenDescription`. */
export async function handWrittenStored(before: Parameters<typeof handWrittenDescription>[0], text: string | null | undefined) {
  const { descriptionMembersOnly, descriptionSharedAt } = await handWrittenDescription(before, text);
  return { descriptionMembersOnly, descriptionSharedAt };
}

export type Visibility = "PRIVATE" | "LINK" | "PUBLIC";

/** The most photographs taken out, or added, in one go. */
export const MOST_AT_ONCE = 500;
