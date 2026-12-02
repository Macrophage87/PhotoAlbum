"use client";

import { Lightbox, useLightbox, type LightboxPhoto } from "./Lightbox";
import { useSelectionContext } from "./selection";
import { ClipTile } from "./ClipTile";
import { FavouriteButton } from "@/components/favourites/FavouriteButton";
import type { FavouriteState } from "@/lib/favourites/queries";
import { PHOTO_DRAG_TYPE, photoPickedUp } from "@/components/timeline/TimelineDrop";
import Link from "next/link";
import { formatDay } from "@/lib/time/format";

export type GridPhoto = LightboxPhoto & {
  thumbUrl: string;
  status: "PENDING" | "PROCESSING" | "READY" | "FAILED";
  badge?: string | null;
  unavailable?: boolean;
  /** Members only: the collections holding this item, shown as chips. */
  collections?: { slug: string; title: string }[];
  /**
   * What the tile says on hover: the caption, then when and where, which is what anyone is actually looking for. The
   * when is the day it was taken where it was taken (YYYY-MM-DD; see `takenDay`).
   */
  takenDay?: string | null;
  placeName?: string | null;
  /** Members only: whether this is one of theirs, and how many of the family have marked it. */
  favourite?: FavouriteState | null;
  /** A panorama: given a tile of its own shape rather than a square crop of its middle. */
  panorama?: { projection: string | null; panoUrl: string } | null;
  /** A 3D scan, which has no picture of its own until a member has opened it once. */
  scan?: { format: string | null; modelUrl: string; hasPoster: boolean; withheld?: boolean } | null;
  /** Its uploader or an admin: a tile that could not be processed is theirs to open, retry or remove, and only theirs to see. */
  canManage?: boolean;
};

/** A panorama gets the wide tile only once it is ready and there is a long copy to fill it. */
function wideTile(p: GridPhoto): boolean {
  return Boolean(p.panorama && p.status === "READY" && !p.videoUrl && !p.youtubeId);
}

/** The date a tile shows on hover: the day it was taken where it was taken, never the reader's or UTC's. */
export function tileDate(takenDay?: string | null): string | null {
  return takenDay ? formatDay(takenDay, "shortYear") : null;
}

export function PhotoGrid({ photos, emptyMessage = "No photos yet.", selectable: selectableProp, selected: selectedProp, onToggle: onToggleProp, draggable = false }: { photos: GridPhoto[]; emptyMessage?: string; selectable?: boolean; selected?: Set<string>; onToggle?: (id: string) => void; /** On the timeline: a tile can be picked up and dropped on an activity or another day. */ draggable?: boolean }) {
  const lb = useLightbox();
  // A grid inside a SelectionProvider (global timeline, unassigned photos) takes its selection from context.
  const ctx = useSelectionContext();
  const selectable = selectableProp ?? (ctx?.active ?? false);
  const selected = selectedProp ?? ctx?.selected;
  const onToggle = onToggleProp ?? ctx?.toggle;
  const ready = photos.filter((p) => p.status === "READY");
  // A file the album could not read is shown to whoever can do something about it, and to nobody else.
  const shown = photos.filter((p) => p.status !== "FAILED" || p.canManage);
  if (shown.length === 0) return <p className="text-muted text-sm">{emptyMessage}</p>;

  return (
    <>
      <ul className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2">
        {shown.map((p) => {
          const readyIndex = ready.findIndex((r) => r.id === p.id);
          const on = Boolean(selectable && selected?.has(p.id));
          const toggles = selectable && (p.status === "READY" || p.status === "FAILED");
          return (
            // A panorama in a square tile is a crop of its middle, which is the one part that says least about it:
            // it takes two columns and its own shape, and the whole sweep is shown rather than cut to fit.
            <li
              key={p.id}
              // The tile carries its item's id so a tile can be found before its picture has been lazily loaded.
              data-photo-id={p.id}
              className={`tile-lazy relative rounded-theme overflow-hidden bg-surface-alt border border-border group ${wideTile(p) ? "col-span-2 aspect-[2/1]" : "aspect-square"} ${draggable && p.status === "READY" ? "cursor-grab active:cursor-grabbing" : ""}`}
              draggable={draggable && p.status === "READY"}
              onDragStart={(e) => {
                // Firefox refuses to start a drag unless something is written to the transfer.
                e.dataTransfer.setData(PHOTO_DRAG_TYPE, p.id);
                e.dataTransfer.setData("text/plain", p.id);
                e.dataTransfer.effectAllowed = "move";
                photoPickedUp(p.id);
              }}
              onDragEnd={() => photoPickedUp(null)}
            >
              {p.status === "READY" || toggles ? (
                // `peer`: the frame drawn last, over the picture, shows where the keyboard is and what is chosen. A ring
                // on the button itself was clipped by the tile and painted under the picture, so it never showed.
                <button type="button" onClick={() => (selectable ? onToggle?.(p.id) : lb.open(readyIndex))} className="peer block w-full h-full focus:outline-none" aria-pressed={selectable ? on : undefined}>
                  {p.status !== "READY" ? (
                    <span className="flex h-full w-full items-center justify-center p-2 text-center text-sm text-muted">Could not be processed</span>
                  ) : p.scan && !p.scan.hasPoster ? (
                    // Nobody has opened it yet, so there is nothing to show but what it is.
                    <span className="flex h-full w-full flex-col items-center justify-center gap-1 text-muted text-sm p-2 text-center">
                      <span aria-hidden className="text-2xl">◈</span>
                      <span>3D scan</span>
                      {p.scan.format && <span className="text-xs uppercase tracking-wide">{p.scan.format}</span>}
                    </span>
                  ) : p.videoUrl ? (
                    <ClipTile src={p.videoUrl} poster={p.thumbUrl} alt={p.alt} durationS={p.durationS ?? null} />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={wideTile(p) ? p.panorama!.panoUrl : p.thumbUrl} alt={p.alt} loading="lazy" className={`w-full h-full transition-transform ${on ? "scale-[0.85] rounded-theme opacity-80" : ""} ${wideTile(p) ? "object-contain bg-black/5" : `object-cover ${on ? "" : "group-hover:scale-[1.03]"}`}`} />
                  )}
                </button>
              ) : p.status === "FAILED" ? (
                // Not a dead square: its uploader (or an admin) opens its page, which says what went wrong in plain
                // words and has "Try again" and "Move to trash" on it.
                <Link href={`/photos/${p.id}`} className="peer flex w-full h-full flex-col items-center justify-center gap-1 p-2 text-center text-sm text-text underline-offset-2 hover:underline focus:outline-none" data-testid="tile-failed">
                  <span>Could not be processed</span>
                  <span className="text-xs text-muted">Open to try again or remove it</span>
                </Link>
              ) : (
                <div className="w-full h-full flex items-center justify-center text-sm text-muted p-2 text-center">Processing…</div>
              )}
              {/* What it is, when and where: always on a touch screen and in larger text, where there is no hover to
                  ask for it; otherwise on hover, or when the keyboard is on the tile. The collections it is in are
                  always shown, just above. Shown without asking, it is kept to one line (on a phone, the caption or
                  else the date) and clear of the corner badge, so the picture is still what the tile is. */}
              <span className={`pointer-events-none absolute inset-x-0 bottom-0 flex max-h-[70%] flex-col justify-end overflow-hidden ${p.youtubeId ? (p.unavailable ? "pr-28" : "pr-14") : p.videoUrl ? "pr-14" : ""}`}>
                {p.collections && p.collections.length > 0 && (
                  <span className="flex gap-1 px-1 pb-1 overflow-hidden" aria-label={`In ${p.collections.map((c) => c.title).join(", ")}`}>
                    {p.collections.slice(0, 2).map((c) => (
                      <span key={c.slug} className="text-xs bg-white/90 text-text rounded px-1.5 py-0.5 truncate max-w-[70%]">{c.title}</span>
                    ))}
                    {p.collections.length > 2 && <span className="text-xs bg-white/90 text-text rounded px-1.5 py-0.5">+{p.collections.length - 2}</span>}
                  </span>
                )}
                {p.status === "READY" && (p.caption || p.title || tileDate(p.takenDay) || p.placeName) && (
                  <span className="block p-1.5 pt-5 pointer-coarse:pt-3 [.large-text_&]:pt-3 bg-gradient-to-t from-black/85 via-black/55 to-transparent opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100 [.large-text_&]:opacity-100 transition-opacity" data-testid="tile-hover">
                    {(p.caption || p.title) && <span className="block text-sm leading-snug text-white line-clamp-2 pointer-coarse:line-clamp-1 [.large-text_&]:line-clamp-1">{p.caption ?? p.title}</span>}
                    {(tileDate(p.takenDay) || p.placeName) && (
                      <span className={`block text-xs text-white/90 truncate ${p.caption || p.title ? "pointer-coarse:hidden" : ""}`}>{[tileDate(p.takenDay), p.placeName].filter(Boolean).join(" · ")}</span>
                    )}
                  </span>
                )}
              </span>
              {/* Hidden while choosing: the tick takes that corner, and a press there should choose, not favourite. */}
              {p.favourite && !selectable && (
                <span className="absolute top-1 right-1 rounded-full bg-black/45 backdrop-blur-sm">
                  {/* Keyed on what the server says, so a refreshed page re-seeds a heart that holds its own state. */}
                  <FavouriteButton key={`${p.favourite.mine}:${p.favourite.count}`} kind="photo" id={p.id} initial={p.favourite} dark size="sm" />
                </span>
              )}
              {p.badge && <span className="absolute top-1 left-1 text-xs bg-black/70 text-white rounded px-1.5 py-0.5">{p.badge}</span>}
              {p.scan && p.scan.hasPoster && <span className="absolute top-1 left-1 text-xs bg-black/70 text-white rounded px-1.5 py-0.5">3D</span>}
              {wideTile(p) && <span className="absolute top-1 left-1 text-xs bg-black/70 text-white rounded px-1.5 py-0.5" style={p.badge ? { top: "1.9rem" } : undefined}>{p.panorama!.projection === "EQUIRECTANGULAR_360" ? "360°" : "Panorama"}</span>}
              {p.youtubeId && (
                <span className="absolute bottom-1 right-1 text-xs bg-black/70 text-white rounded px-1.5 py-0.5 pointer-events-none" aria-hidden="true">
                  ▶ {p.unavailable ? "no longer available" : "video"}
                </span>
              )}
              {toggles && (
                <span className={`pointer-events-none absolute top-1.5 right-1.5 w-8 h-8 rounded-full border-2 border-white shadow flex items-center justify-center text-lg font-bold ${on ? "bg-primary text-primary-fg" : "bg-black/45"}`} aria-hidden="true">
                  {on ? "✓" : ""}
                </span>
              )}
              {/* Drawn over everything else in the tile, so neither the picture nor the tile's edge can hide it: a thick
                  frame in the theme's colour round a chosen tile, and the focus ring (dark and light, to show on any
                  picture) round the one the keyboard is on. */}
              <span aria-hidden="true" className={`pointer-events-none absolute inset-0 rounded-theme ${on ? "ring-[6px] ring-inset ring-primary" : ""} peer-focus-visible:ring-4 peer-focus-visible:ring-inset peer-focus-visible:ring-ring peer-focus-visible:border-2 peer-focus-visible:border-text`} />
            </li>
          );
        })}
      </ul>
      {lb.index !== null && <Lightbox photos={ready} index={lb.index} onClose={lb.close} onNavigate={lb.open} />}
    </>
  );
}
