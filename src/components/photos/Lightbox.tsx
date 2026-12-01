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
import { ZoomableImage } from "./ZoomableImage";

export type LightboxPhoto = { id: string; mediumUrl: string; width: number | null; height: number | null; caption: string | null; alt: string; /** Shown to members only; never set for anonymous viewers. */ uploadedBy?: string | null; /** Set for embedded videos: the lightbox shows the click-to-play facade instead of the image. */ youtubeId?: string | null; title?: string | null; /** Set for uploaded clips: plays inline with controls. */ videoUrl?: string | null; durationS?: number | null; /** Its uploader and admins can tag a pet from here (and take a scan's first still). */ canTag?: boolean; /** The picture at full size, opened from the viewer's "Full size" in a tab of its own. */ originalUrl?: string | null; /** A panorama, shown filling the height and panned sideways rather than shrunk to fit. */ panorama?: { projection: string | null; panoUrl: string } | null; /** A 3D scan, turned in place; `withheld` when this viewer may not have its file at all. */ scan?: { format: string | null; modelUrl: string; hasPoster: boolean; withheld?: boolean } | null };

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

/** The viewer's own buttons: words, not glyphs, at least 48px, on its black. */
const DARK_BUTTON = "inline-flex min-h-12 min-w-12 items-center justify-center gap-1.5 rounded-theme px-3 text-base font-medium text-white hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-40";

/** Whether this person has asked their device for less movement: a clip then waits to be started. */
function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

/** "Photo 3 of 20" said to a screen reader on every change, with what it shows. */
export function lightboxAnnouncement(alt: string, index: number, total: number): string {
  return total > 1 ? `${alt}. ${index + 1} of ${total}.` : alt;
}

export function Lightbox({ photos, index, onClose, onNavigate, share = null }: { photos: LightboxPhoto[]; index: number; onClose: () => void; onNavigate: (i: number) => void; /** On a share page: the token that lets the info request through without a cookie. */ share?: { token: string; kind: string } | null }) {
  const photo = photos[index];
  const prev = useCallback(() => onNavigate((index - 1 + photos.length) % photos.length), [index, photos.length, onNavigate]);
  const next = useCallback(() => onNavigate((index + 1) % photos.length), [index, photos.length, onNavigate]);
  // On a phone the photograph has the screen, and its details are a sheet opened by "Details".
  const [details, setDetails] = useState(false);
  const [calm] = useState(prefersReducedMotion);

  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const detailsRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  // The history entry this viewer added on opening, so the phone's or browser's Back closes it.
  const marker = useRef<string | null>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      // Keep keyboard focus inside the dialog.
      if (dialogRef.current) trapTab(e, dialogRef.current);
    };
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    // Back closes the viewer, as it closes anything else on a phone, rather than leaving the page and the place in a
    // long grid with it. The entry has the page's own address, so nothing about the page changes.
    const id = `lightbox-${Date.now()}`;
    marker.current = id;
    window.history.pushState({ ...(window.history.state ?? {}), lightbox: id }, "");
    const onPop = (e: PopStateEvent) => {
      if ((e.state as { lightbox?: string } | null)?.lightbox === id) return;
      marker.current = null;
      onCloseRef.current();
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("popstate", onPop);
      document.body.style.overflow = "";
      opener?.focus?.();
    };
    // Focus management runs once per open; navigation between photos keeps focus where it is.
  }, []);

  /** Close by going back over the entry the viewer added, so Back afterwards goes where it would have before. */
  const close = useCallback(() => {
    if (marker.current && (window.history.state as { lightbox?: string } | null)?.lightbox === marker.current) window.history.back();
    else onClose();
  }, [onClose]);

  const openDetails = () => {
    setDetails(true);
    requestAnimationFrame(() => sheetRef.current?.focus());
  };
  const closeDetails = useCallback(() => {
    setDetails(false);
    requestAnimationFrame(() => detailsRef.current?.focus());
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = lightboxKeyAction(e);
      // Escape puts away an open details sheet first, then closes the viewer.
      if (action === "close" && details) closeDetails();
      else if (action === "close") close();
      if (action === "prev") prev();
      if (action === "next") next();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, prev, next, details, closeDetails]);

  if (!photo) return null;
  const plain = !photo.videoUrl && !photo.youtubeId && !photo.scan && !photo.panorama;
  return (
    // role and aria-modal also tell the print styles to print the viewer alone (see globals.css).
    <div ref={dialogRef} className="fixed inset-0 z-50 bg-black flex flex-col" role="dialog" aria-modal="true" aria-label={`Photo viewer: ${photo.alt}`} data-lightbox data-testid="lightbox">
      {/* Said once per photo, so moving on with the buttons or the arrow keys is heard, not only seen. */}
      <p className="sr-only" aria-live="polite" aria-atomic="true" data-testid="lightbox-announce">{lightboxAnnouncement(photo.alt, index, photos.length)}</p>
      <div className="flex flex-wrap items-center gap-1 px-2 py-1 text-white" data-print="hide">
        <button ref={closeRef} type="button" onClick={close} className={DARK_BUTTON}>
          Close
        </button>
        <div className="ml-auto flex flex-wrap items-center gap-1">
          {photo.originalUrl && (
            // The picture at its full size, in a tab of its own: always something the browser can draw.
            <a href={photo.originalUrl} target="_blank" rel="noreferrer" className={DARK_BUTTON} data-testid="lightbox-full-size">Full size</a>
          )}
          <button type="button" onClick={() => window.print()} className={DARK_BUTTON} data-testid="lightbox-print">Print</button>
          <button ref={detailsRef} type="button" onClick={() => (details ? closeDetails() : openDetails())} aria-expanded={details} aria-controls="lightbox-details" className={`${DARK_BUTTON} lg:hidden`} data-testid="lightbox-details-button">
            {details ? "Hide details" : "Details"}
          </button>
        </div>
      </div>
      <div className="relative flex-1 min-h-0 flex flex-col lg:flex-row">
        {/* min-w-0: beside the details, the picture's column is as wide as the screen leaves it, not as wide as what is in
            it. A panorama drawn at full height is thousands of pixels across, and without this it pushed the column (and
            its scroller) out to that width, so there was nothing to drag across and the details were cut off. */}
        <div className="relative flex-1 min-h-0 min-w-0 flex flex-col items-center justify-center gap-2 p-1 sm:p-2">
          <div className="relative flex-1 min-h-0 w-full flex items-center justify-center">
            {photo.videoUrl ? (
              <video key={photo.id} src={photo.videoUrl} poster={photo.mediumUrl} controls autoPlay={!calm} playsInline className="max-h-full max-w-full" />
            ) : photo.youtubeId ? (
              <div className="w-full max-w-5xl">
                <YouTubeEmbed videoId={photo.youtubeId} posterUrl={photo.mediumUrl} title={photo.title ?? photo.alt} />
              </div>
            ) : photo.scan ? (
              <div className="w-full max-w-3xl h-full">
                <ScanViewer photoId={photo.id} modelUrl={photo.scan.modelUrl} format={photo.scan.format} withheld={photo.scan.withheld} posterUrl={photo.scan.hasPoster ? photo.mediumUrl : null} canPoster={Boolean(photo.canTag)} alt={photo.alt} className="h-full min-h-64" />
              </div>
            ) : photo.panorama ? (
              // A panorama fills the height and is dragged: fitting a 10:1 sweep to the width of a phone leaves a
              // strip an inch tall, which is the one way of showing it that throws away why it was taken.
              <div className="w-full h-full" data-testid="lightbox-panorama">
                <PanoramaView
                  src={photo.panorama.panoUrl}
                  alt={photo.alt}
                  wrap={photo.panorama.projection === "EQUIRECTANGULAR_360"}
                  axis={(photo.width ?? 0) >= (photo.height ?? 0) ? "horizontal" : "vertical"}
                  className="h-full w-full max-w-full bg-black/40"
                >
                  <PanoramaHint label={panoramaLabel(photo.panorama.projection)} />
                </PanoramaView>
              </div>
            ) : (
              // Keyed by the photo, so each one opens at its normal size.
              <ZoomableImage key={photo.id} src={photo.mediumUrl} alt={photo.alt} onSwipe={photos.length > 1 ? (dir) => (dir === "next" ? next() : prev()) : undefined} />
            )}
          </div>
          {photo.caption && (
            <p className={`max-w-3xl text-center text-white text-lg sm:text-xl font-medium leading-snug ${plain ? "line-clamp-2" : ""}`} data-testid="lightbox-caption">{photo.caption}</p>
          )}
          <div className="flex w-full items-center justify-center gap-2 text-white" data-print="hide">
            {photos.length > 1 && (
              <button type="button" onClick={prev} className={DARK_BUTTON} data-testid="lightbox-prev">
                <span aria-hidden="true">‹</span> Previous
              </button>
            )}
            <span className="min-w-20 text-center text-base text-white/90" data-testid="lightbox-counter">
              {index + 1} of {photos.length}
            </span>
            {photos.length > 1 && (
              <button type="button" onClick={next} className={DARK_BUTTON} data-testid="lightbox-next">
                Next <span aria-hidden="true">›</span>
              </button>
            )}
          </div>
        </div>
        {/* Beside the picture on a wide screen. On a phone a sheet over the lower part of it, opened by "Details" and
            closed again, so the photograph has the whole screen until somebody asks for more; printed either way. */}
        <aside
          id="lightbox-details"
          ref={sheetRef}
          tabIndex={-1}
          aria-label="Details"
          className={`${details ? "fixed inset-x-0 bottom-0 z-10 max-h-[75vh] rounded-t-2xl border-t border-white/20 shadow-2xl" : "hidden print:block"} overflow-y-auto bg-neutral-950 focus:outline-none lg:static lg:z-auto lg:block lg:max-h-none lg:w-96 lg:flex-none lg:rounded-none lg:border-t-0 lg:border-l lg:border-white/10 lg:bg-black/40 lg:shadow-none`}
        >
          {details && (
            <div className="sticky top-0 z-10 flex justify-end bg-neutral-950 px-2 pt-2 lg:hidden" data-print="hide">
              <button type="button" onClick={closeDetails} className={DARK_BUTTON}>Hide details</button>
            </div>
          )}
          <LightboxInfo key={photo.id} photoId={photo.id} share={share} />
          {photo.canTag && <div className="px-4 pb-4 text-base text-white/90" data-print="hide"><PetTagger photoId={photo.id} dark /></div>}
          {/* Anybody who can see the photograph can write to the family about it; the note page checks that again. */}
          <div className="px-4 pb-4 text-base" data-print="hide">
            <Link href={`/note?photo=${encodeURIComponent(photo.id)}`} prefetch={false} className="text-white/85 underline underline-offset-2 hover:text-white" data-testid="lightbox-note">Send a note about this photo</Link>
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
