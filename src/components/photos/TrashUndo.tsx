"use client";

import { useSyncExternalStore, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Button } from "@/components/ui";
import { undoTrash } from "@/app/photos/undo-trash-actions";

/**
 * What was just moved to the trash from a gallery, so the gallery can say so and offer Undo.
 *
 * Kept outside React: trashing changes how many photographs the page holds, and the gallery is rebuilt from scratch
 * when that happens (see the trip's Photos page), which would take anything kept in its own state with it. Tied to
 * the page it happened on, so the line does not follow the member elsewhere.
 */
type Trashed = { ids: string[]; path: string } | null;

let trashed: Trashed = null;
const listeners = new Set<() => void>();
const set = (next: Trashed) => {
  trashed = next;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Called by a gallery once its selection has gone to the trash. */
export function rememberTrashed(ids: string[]): void {
  if (ids.length) set({ ids, path: window.location.pathname });
}

/** "Moved 3 photos to the trash. [Undo]": shown at the top of the gallery they were moved from. */
export function TrashUndoNotice() {
  const now = useSyncExternalStore(subscribe, () => trashed, () => null);
  const pathname = usePathname();
  const router = useRouter();
  const [pending, start] = useTransition();
  if (!now || now.path !== pathname) return null;
  const n = now.ids.length;
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-theme border border-border bg-surface-alt p-3 text-sm" data-testid="trash-undo">
      <span>
        Moved {n === 1 ? "1 photo" : `${n} photos`} to the trash. You can undo this until this time tomorrow; after that, ask whoever runs the album to put {n === 1 ? "it" : "them"} back.
      </span>
      <Button size="md" variant="secondary" disabled={pending} onClick={() => start(async () => { await undoTrash(now.ids); set(null); router.refresh(); })}>
        {pending ? "Putting back…" : "Undo"}
      </Button>
      <Button size="md" variant="ghost" onClick={() => set(null)}>OK</Button>
    </div>
  );
}
