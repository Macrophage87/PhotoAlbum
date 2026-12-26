/**
 * Stephen's rule for somebody else's photographs: whoever moves them, an admin included, may make them more private,
 * never seen more widely. Only whoever added a photograph can choose to show it to more people.
 */

const WIDTH = { PRIVATE: 0, LINK: 1, PUBLIC: 2 } as const;
export type Width = keyof typeof WIDTH;

/**
 * Whether somebody else's photographs may be moved from `source` to `target`: only to somewhere seen no more widely.
 * No trip is the narrowest of all (on no trip a photograph is members-only, but for a public collection it is in,
 * which the move does not change; see visibleMediaWhere), then a members-only trip, then a link-shared one, then a
 * public one. A public trip's photographs may go to another public trip (the same everyone) or to a link-shared one;
 * a link-shared trip's never to a different link-shared trip, whose link goes to different people.
 */
export function othersMayGoTo(source: { id: string; visibility: Width }, target: { id: string; visibility: Width } | null): boolean {
  if (!target || target.visibility === "PRIVATE") return true;
  const from = WIDTH[source.visibility], to = WIDTH[target.visibility];
  if (to < from) return true;
  return to === from && target.visibility === "PUBLIC";
}
