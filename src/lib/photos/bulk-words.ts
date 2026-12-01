/**
 * What a bulk move or filing did, in words. A selection can reach across the family's photos, and only a member's
 * own (or anything, for an admin) can be moved, so "5 photos moved" when none of them were would be worse than
 * silence. This says what changed, what was already there, and whose the rest are.
 */
export type BulkOutcome = { changed: number; already: number; notYours: number; owners: string[] };

const items = (n: number) => `${n} photo${n === 1 ? "" : "s"}`;

export function describeBulk(r: BulkOutcome, verb: { done: string; doing: string }): string {
  const parts: string[] = [];
  if (r.changed) parts.push(`${items(r.changed)} ${verb.done}.`);
  if (r.already) parts.push(`${r.already === 1 ? "1 was" : `${r.already} were`} already there.`);
  if (r.notYours) {
    const are = r.notYours === 1 ? "is" : "are";
    const them = r.notYours === 1 ? "it" : "them";
    parts.push(
      r.owners.length === 1
        ? `${r.notYours} ${are} ${r.owners[0]}'s, so only ${r.owners[0]} or an admin can ${verb.doing} ${them}.`
        : `${r.notYours} ${are} other family members' photos, so only they or an admin can ${verb.doing} ${them}.`,
    );
  }
  if (!r.changed) parts.unshift("Nothing was changed.");
  return parts.join(" ");
}
