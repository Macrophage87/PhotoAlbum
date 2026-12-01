"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { YouTubeEmbed } from "@/components/videos/YouTubeEmbed";
import { PanoramaView, PanoramaHint } from "./PanoramaView";
import { ScanViewer } from "@/components/scans/ScanViewer";
import { panoramaLabel } from "@/lib/images/panorama";
import { PetTagger } from "@/components/people/PetTagger";
import { LightboxInfo } from "./LightboxInfo";
import { trapTab } from "@/components/ui/focus-trap";

export type LightboxPhoto = { id: string; mediumUrl: string; width: number | null; height: number | null; caption: string | null; alt: string; /** Shown to members only; never set for anonymous viewers. */ uploadedBy?: string | null; /** Set for embedded videos: the lightbox shows the click-to-play facade instead of the image. */ youtubeId?: string | null; title?: string | null; /** Set for uploaded clips: plays inline with controls. */ videoUrl?: string | null; durationS?: number | null; /** Its uploader and admins can tag a pet from here (and take a scan's first still). */ canTag?: boolean; /** Full-size file, opened by a second click on the picture. */ originalUrl?: string | null; /** A panorama, shown filling the height and panned sideways rather than shrunk to fit. */ panorama?: { projection: string | null; panoUrl: string } | null; /** A 3D scan, turned in place; `withheld` when this viewer may not have its file at all. */ scan?: { format: string | null; modelUrl: string; hasPoster: boolean; withheld?: boolean } | null };

/**
 * Where the arrow keys already mean something — the caret in a field, panning a panorama or a map, turning a scan,
 * seeking a clip — they are left to it rather than taken to change photos, which would also throw away whatever was
 * being typed in the info panel.
 */
const OWNS_ARROWS = "input, textarea, select, [contenteditable]:not([contenteditable=false]), [data-testid=panorama-view], .maplibregl-map, model-viewer, video, [role=slider], [role=listbox], [role=combobox]";

/** What a key pressed while the lightbox is open should do to it, if anything. */
export function lightboxKeyAction(e: { key: string; defaultPrevented: boolean; target: EventTarget | null }): "close" | "prev" | "next" | null {
  if (e.defaultPrevented) return null;
  const el = e.target as { isContentEditable?: boolean; closest?: (selector: string) => unknown; tagName?: string; value?: unknown } | null;
  // Escape closes the viewer, except from a box somebody has written in: closing would throw a half-written
  // comment away with no way back. Emptying the box, or moving out of it, lets Escape close as usual.
  if (e.key === "Escape") return el?.tagName === "TEXTAREA" && typeof el.value === "string" && el.value.trim() !== "" ? null : "close";
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return null;
  if (el?.isContentEditable || (typeof el?.closest === "function" && el.closest(OWNS_ARROWS))) return null;
  return e.key === "ArrowLeft" ? "prev" : "next";
}

export function Lightbox({ photos, index, onClose, onNavigate, share = null }: { photos: LightboxPhoto[]; index: number; onClose: () => void; onNavigate: (i: number) => void; /** On a share page: the token that lets the info request through without a cookie. */ share?: { token: string; kind: string } | null }) {
  const photo = photos[index];
  const prev = useCallback(() => onNavigate((index - 1 + photos.length) % photos.length), [index, photos.length, onNavigate]);
  const next = useCallback(() => onNavigate((index + 1) % photos.length), [index, photos.length, onNavigate]);

  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      // Keep keyboard focus inside the dialog.
      if (dialogRef.current) trapTab(e, dialogRef.current);
    };
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
      opener?.focus?.();
    };
    // Focus management runs once per open; navigation between photos keeps focus where it is.
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = lightboxKeyAction(e);
      if (action === "close") onClose();
      if (action === "prev") prev();
      if (action === "next") next();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, prev, next]);

  if (!photo) return null;
  return (
    // Opaque on a phone, where the details panel fills the lower half and the page behind showed through its text.
    <div ref={dialogRef} className="fixed inset-0 z-50 bg-black lg:bg-black/95 flex flex-col" onClick={onClose} role="dialog" aria-modal="true" aria-label="Photo viewer">
      <div className="flex items-center justify-between p-3 text-white/80 text-sm" onClick={(e) => e.stopPropagation()}>
        <span>
          {index + 1} / {photos.length}
        </span>
        <div className="flex items-center gap-3">
          <button ref={closeRef} onClick={onClose} className="px-2 py-1 rounded hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white" aria-label="Close">
            ✕
          </button>
        </div>
      </div>
      {/*
        On a phone the two panes share the screen rather than the picture pushing the details off the bottom: the
        media takes the top half and the details scroll in what is left, so the title and date are there without
        anyone having to guess that the page scrolls. On a wide screen the details are a column beside the picture.
      */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row lg:overflow-hidden">
        {/* min-w-0: beside the details, the picture's column is as wide as the screen leaves it, not as wide as what is in
            it. A panorama drawn at full height is thousands of pixels across, and without this it pushed the column (and
            its scroller) out to that width, so there was nothing to drag across and the details were cut off. */}
        <div className="relative shrink-0 lg:shrink lg:flex-1 flex flex-col items-center justify-center min-w-0 lg:min-h-0 px-12 py-2 gap-2 lg:gap-3">
          {photos.length > 1 && (
            <button onClick={(e) => { e.stopPropagation(); prev(); }} className="absolute left-2 top-1/2 -translate-y-1/2 text-white/80 hover:text-white text-3xl p-3" aria-label="Previous">
              ‹
            </button>
          )}
          {photo.videoUrl ? (
            <video key={photo.id} src={photo.videoUrl} poster={photo.mediumUrl} controls autoPlay playsInline className="max-h-[46vh] lg:max-h-[80vh] max-w-full" onClick={(e) => e.stopPropagation()} />
          ) : photo.youtubeId ? (
            <div className="w-full max-w-5xl" onClick={(e) => e.stopPropagation()}>
              <YouTubeEmbed videoId={photo.youtubeId} posterUrl={photo.mediumUrl} title={photo.title ?? photo.alt} />
            </div>
          ) : photo.scan ? (
            <div className="w-full max-w-3xl" onClick={(e) => e.stopPropagation()}>
              <ScanViewer photoId={photo.id} modelUrl={photo.scan.modelUrl} format={photo.scan.format} withheld={photo.scan.withheld} posterUrl={photo.scan.hasPoster ? photo.mediumUrl : null} canPoster={Boolean(photo.canTag)} alt={photo.alt} className="h-[46vh] lg:h-[62vh]" />
            </div>
          ) : photo.panorama ? (
            // A panorama fills the height and is dragged: fitting a 10:1 sweep to the width of a phone leaves a
            // strip an inch tall, which is the one way of showing it that throws away why it was taken. Like every
            // other kind of picture here, a click or tap on it stays with it rather than closing the viewer.
            <div className="w-full" data-testid="lightbox-panorama" onClick={(e) => e.stopPropagation()}>
              <PanoramaView
                src={photo.panorama.panoUrl}
                alt={photo.alt}
                wrap={photo.panorama.projection === "EQUIRECTANGULAR_360"}
                axis={(photo.width ?? 0) >= (photo.height ?? 0) ? "horizontal" : "vertical"}
                className="h-[46vh] lg:h-[72vh] w-full max-w-full bg-black/40"
              >
                <PanoramaHint label={panoramaLabel(photo.panorama.projection)} />
                {/* What is panned across is a smaller copy; the whole of it is a click away, as on its own page. Laid
                    over the corner rather than under it, so a short screen gives none of its height to the link. */}
                {photo.originalUrl ? (
                  <a href={photo.originalUrl} target="_blank" rel="noreferrer" title="Open the full-size photo" className="absolute right-2 top-2 rounded-full bg-black/60 px-3 py-1 text-xs text-white/90 hover:text-white" data-testid="lightbox-full-size">Full size</a>
                ) : null}
              </PanoramaView>
            </div>
          ) : photo.originalUrl ? (
            // A second click on the picture opens the full-size file in its own tab.
            <a href={photo.originalUrl} target="_blank" rel="noreferrer" title="Open the full-size photo" className="max-h-full max-w-full" onClick={(e) => e.stopPropagation()}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo.mediumUrl} alt={photo.alt} className="max-h-[46vh] lg:max-h-[72vh] max-w-full object-contain select-none" />
            </a>
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={photo.mediumUrl} alt={photo.alt} className="max-h-[46vh] lg:max-h-[72vh] max-w-full object-contain select-none" onClick={(e) => e.stopPropagation()} />
          )}
          {photos.length > 1 && (
            <button onClick={(e) => { e.stopPropagation(); next(); }} className="absolute right-2 top-1/2 -translate-y-1/2 text-white/80 hover:text-white text-3xl p-3" aria-label="Next">
              ›
            </button>
          )}
          {photo.caption && (
            <p className="max-w-3xl text-center text-white text-base sm:text-xl font-medium leading-snug drop-shadow" data-testid="lightbox-caption" onClick={(e) => e.stopPropagation()}>{photo.caption}</p>
          )}
        </div>
        <aside className="flex-1 min-h-0 overflow-y-auto lg:flex-none lg:w-80 xl:w-96 bg-neutral-950 lg:bg-black/40 border-t lg:border-t-0 lg:border-l border-white/10" onClick={(e) => e.stopPropagation()}>
          <LightboxInfo key={photo.id} photoId={photo.id} share={share} />
          {photo.canTag && <div className="px-4 pb-4 text-sm text-white/90"><PetTagger photoId={photo.id} dark /></div>}
          {/* Anybody who can see the photograph can write to the family about it; the note page checks that again. */}
          <div className="px-4 pb-4 text-sm">
            <Link href={`/note?photo=${encodeURIComponent(photo.id)}`} prefetch={false} className="text-white/70 underline underline-offset-2 hover:text-white" data-testid="lightbox-note">Send a note about this photo</Link>
          </div>
        </aside>
      </div>
    </div>
  );
}

/** Small hook so any grid can open the shared lightbox. */
export function useLightbox() {
  const [index, setIndex] = useState<number | null>(null);
  return { index, open: setIndex, close: () => setIndex(null) };
}
