"use client";

import { useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { PhotoGrid, type GridPhoto } from "./PhotoGrid";
import { LoadMoreSentinel, useLoadMore } from "./LoadMore";
import { Button, Select } from "@/components/ui";
import { bulkAssignActivity, bulkAutoColour, bulkMoveToTrip, bulkTrash, undoAutoColour } from "@/app/photos/bulk-actions";
import { describeBulk } from "@/lib/photos/bulk-words";
import { describeAutoColour, describeUndoColour } from "@/lib/photos/auto-colour";
import { removeFromTrip } from "@/app/trips/[slug]/actions";
import { BulkTrashControl } from "./TrashButton";
import { addToCollection } from "@/app/collections/actions";
import { ContainerPicker, type Container } from "@/components/containers/ContainerPicker";
import { previewAddToCollection, previewMoveToTrip } from "@/app/photos/exposure-actions";
import { bulkFollowTime } from "@/app/photos/activity-actions";
import { TrashUndoNotice } from "./TrashUndo";

type Option = { id: string; title: string };

/** Gallery with an optional selection mode for members: assign to an activity, move trips, or delete. */
export function TripGallery({ photos: initialPhotos, activities, editable, emptyMessage, more, tripSlug }: { photos: GridPhoto[]; activities: Option[]; editable: boolean; emptyMessage: string; /** Cursor pagination: where to fetch the next page and how many items there are in all. */ more?: { url: string; nextCursor: string | null; total: number }; /** The trip these are on, so a selection can be taken off it. */ tripSlug?: string }) {
  const paged = useLoadMore(more?.url ?? "", more?.nextCursor ?? null, initialPhotos);
  const photos = paged.photos;
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [activityId, setActivityId] = useState("");
  // The trip and collection are searched for rather than chosen from a list of everything: see ContainerPicker.
  const [trip, setTrip] = useState<Container | null>(null);
  const [moving, setMoving] = useState(false); // "no trip" is a real choice, so a null trip is not the same as nothing chosen
  const [collection, setCollection] = useState<Container | null>(null);
  const [pending, start] = useTransition();
  const [notice, setNotice] = useState<string | null>(null);
  /** What the last auto-colour run touched, so the whole batch can be handed back in one press. */
  const [undoable, setUndoable] = useState<string[]>([]);
  const router = useRouter();
  const search = useSearchParams();
  const ids = [...selected];

  // Whatever the bar did is said once it is done (a sentence from the action), so a press that changed nothing, or
  // only some of them, is not mistaken for one that worked.
  const run = (fn: () => Promise<string | void>) =>
    start(async () => {
      const said = await fn();
      setSelected(new Set());
      setSelecting(false);
      if (said) setNotice(said);
    });
  const autoColour = () =>
    start(async () => {
      const r = await bulkAutoColour(ids);
      setUndoable(r.changed);
      setSelected(new Set());
      setSelecting(false);
      setNotice(describeAutoColour(r));
      router.refresh();
    });

  const undoColour = (which: string[]) =>
    start(async () => {
      const n = await undoAutoColour(which);
      setUndoable([]);
      setNotice(describeUndoColour(n));
      router.refresh();
    });

  /** Ask before a change that makes photos visible to more people. */
  const confirmExposure = async (warnings: string[]) => warnings.length === 0 || window.confirm(`${warnings.join("\n")}\n\nContinue?`);

  return (
    <div className="space-y-3">
      <TrashUndoNotice />
      {editable && photos.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {!selecting ? (
            <>
              <Button variant="secondary" size="sm" onClick={() => { setSelecting(true); setNotice(null); }}>
                Select photos
              </Button>
              {notice && <span className="text-muted" role="status">{notice}</span>}
              {undoable.length > 0 && (
                <Button variant="ghost" size="sm" disabled={pending} onClick={() => undoColour(undoable)} data-testid="undo-auto-color">
                  Undo auto color
                </Button>
              )}
            </>
          ) : (
            <>
              <span className="text-muted">{ids.length} selected</span>
              <Button variant="ghost" size="sm" onClick={() => setSelected(new Set(photos.map((p) => p.id)))}>
                All
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
                None
              </Button>
              <span className="mx-1 text-border">|</span>
              <div className="w-48">
                <Select aria-label="Activity to assign" value={activityId} onChange={(e) => setActivityId(e.target.value)} className="h-8 text-sm">
                  <option value="">Activity…</option>
                  <option value="__auto">Follow the time</option>
                  <option value="__none">No activity (keep it off)</option>
                  {activities.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.title}
                    </option>
                  ))}
                </Select>
              </div>
              <Button size="sm" variant="secondary" disabled={!ids.length || !activityId || pending} onClick={() => run(async () => { if (activityId === "__auto") { await bulkFollowTime(ids); return; } return describeBulk(await bulkAssignActivity(ids, activityId === "__none" ? null : activityId), { done: "changed", doing: "change" }); })}>
                Assign
              </Button>
              <div className="w-48">
                <ContainerPicker kind="trip" value={trip} onChange={(v) => { setTrip(v); setMoving(true); }} allowNone noneLabel="No trip" placeholder="Move to trip…" />
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={!ids.length || !moving || pending}
                onClick={() =>
                  run(async () => {
                    const target = trip?.id ?? null;
                    if (await confirmExposure(await previewMoveToTrip(ids, target))) return describeBulk(await bulkMoveToTrip(ids, target), { done: "moved", doing: "move" });
                  })
                }
              >
                Move
              </Button>
              {(
                <>
                  <div className="w-48">
                    <ContainerPicker kind="collection" value={collection} onChange={setCollection} placeholder="Add to collection…" />
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!ids.length || !collection || pending}
                    onClick={() =>
                      run(async () => {
                        if (!collection) return;
                        if (!(await confirmExposure(await previewAddToCollection(ids, collection.id)))) return;
                        const n = await addToCollection(collection.id, ids);
                        return `${n} photo${n === 1 ? "" : "s"} added to ${collection.title}.${ids.length > n ? ` ${ids.length - n === 1 ? "1 was" : `${ids.length - n} were`} already in it.` : ""}`;
                      })
                    }
                  >
                    Add
                  </Button>
                </>
              )}
              <Button size="sm" variant="secondary" disabled={!ids.length || pending} onClick={autoColour} data-testid="auto-color">
                {pending ? "Working…" : "Auto color"}
              </Button>
              {tripSlug && (
                <Button
                  size="sm"
                  variant="danger"
                  disabled={!ids.length || pending}
                  data-testid="remove-from-trip"
                  onClick={() =>
                    start(async () => {
                      const r = await removeFromTrip(tripSlug, ids);
                      setSelected(new Set());
                      setSelecting(false);
                      // Said by the page rather than kept here: the gallery is rebuilt from scratch whenever the
                      // number of photographs changes, which is exactly what this button does, and anything held
                      // in the gallery itself goes with it. Whatever the gallery was narrowed to is kept.
                      const next = new URLSearchParams(search.toString());
                      next.set("removed", String(r.removed));
                      if (r.notYours) next.set("notyours", String(r.notYours));
                      router.push(`/trips/${tripSlug}/photos?${next.toString()}`);
                    })
                  }
                >
                  Take off this trip
                </Button>
              )}
              <BulkTrashControl count={ids.length} disabled={!ids.length || pending} onTrash={async (reason, note) => { const went = await bulkTrash(ids, reason, note); setSelected(new Set()); return went; }} />
              <Button variant="ghost" size="sm" onClick={() => { setSelecting(false); setSelected(new Set()); }}>
                Done
              </Button>
            </>
          )}
        </div>
      )}
      <PhotoGrid
        photos={photos}
        emptyMessage={emptyMessage}
        selectable={selecting}
        selected={selected}
        onToggle={(id) =>
          setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          })
        }
      />
      {more && <LoadMoreSentinel hasMore={paged.hasMore} loading={paged.loading} error={paged.error} onLoad={paged.loadMore} pages={paged.pages} shown={photos.length} total={more.total} />}
    </div>
  );
}
