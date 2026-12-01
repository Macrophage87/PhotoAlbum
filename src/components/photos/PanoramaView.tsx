"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * A panorama shown as a panorama: filling the height of whatever box it is given and panned sideways, rather than
 * shrunk until the whole sweep fits and none of it can be seen.
 *
 * It pans by scrolling, so a phone's own touch scrolling, a trackpad and the keyboard all work without any help;
 * a mouse gets drag-to-pan on top of that, which is what people try first. A full 360 is drawn twice end to end
 * and the scroll position wrapped, so panning runs on round the horizon instead of stopping at a seam.
 */
export function PanoramaView({ src, alt, wrap = false, axis = "horizontal", className, children }: {
  src: string;
  alt: string;
  /** A full 360: the two edges meet, so panning can run on for ever. */
  wrap?: boolean;
  axis?: "horizontal" | "vertical";
  className?: string;
  children?: React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const from = useRef({ pointer: 0, scroll: 0 });
  // Whether the pointer has travelled since it went down. A ref, not state: the click that ends a drag arrives after
  // React has already flushed setDragging(false), so the state reads false by the time the click needs it.
  const moved = useRef(false);
  const horizontal = axis === "horizontal";

  // Start in the middle: a panorama has as much to see one way as the other, and a 360 needs room on both sides.
  const centre = useCallback(() => {
    const el = box.current;
    if (!el) return;
    if (horizontal) el.scrollLeft = wrap ? el.scrollWidth / 4 : (el.scrollWidth - el.clientWidth) / 2;
    else el.scrollTop = wrap ? el.scrollHeight / 4 : (el.scrollHeight - el.clientHeight) / 2;
  }, [horizontal, wrap]);

  const onScroll = () => {
    const el = box.current;
    if (!el || !wrap) return;
    // Two copies end to end: stepping back by one copy's length whenever the scroll passes it keeps the picture
    // where it appears to be while leaving somewhere to carry on to.
    // The window is kept within one copy's length starting at `low`, chosen so that both ends of that range leave
    // the whole of the window on the picture whatever the size of the box: in a tall viewer a copy is barely wider
    // than the screen, and fixed quarter marks put the start at the far end with nowhere left to drag.
    const span = (horizontal ? el.scrollWidth : el.scrollHeight) / 2;
    const seen = horizontal ? el.clientWidth : el.clientHeight;
    if (seen >= span) return; // wider than one copy: there is no seam to hide, so it simply scrolls
    const low = (span - seen) / 2;
    const at = horizontal ? el.scrollLeft : el.scrollTop;
    const wrapped = at < low ? at + span : at >= low + span ? at - span : null;
    if (wrapped === null) return;
    if (horizontal) el.scrollLeft = wrapped;
    else el.scrollTop = wrapped;
    // A drag in progress measures from where it began; move that by the same copy so the next step carries on.
    from.current.scroll += wrapped - at;
  };

  return (
    // The overlay sits outside the scroller, so a hint stays put instead of scrolling away with the picture.
    <div className={`relative ${className ?? ""}`}>
      <div
        ref={box}
        onScroll={onScroll}
        data-testid="panorama-view"
        tabIndex={0}
        aria-label={`${alt} — a panorama; drag or scroll to look around`}
        className={`h-full w-full ${horizontal ? "overflow-x-auto overflow-y-hidden" : "overflow-y-auto overflow-x-hidden"} overscroll-contain select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60 ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
        onPointerDown={(e) => {
          moved.current = false;
          if (e.pointerType === "touch") return; // the browser's own scrolling is better than anything done by hand
          e.preventDefault();
          e.stopPropagation();
          const el = box.current;
          if (!el) return;
          el.setPointerCapture(e.pointerId);
          from.current = { pointer: horizontal ? e.clientX : e.clientY, scroll: horizontal ? el.scrollLeft : el.scrollTop };
          setDragging(true);
        }}
        onPointerMove={(e) => {
          if (!dragging) return;
          const el = box.current;
          if (!el) return;
          const delta = (horizontal ? e.clientX : e.clientY) - from.current.pointer;
          if (Math.abs(delta) > 3) moved.current = true;
          if (horizontal) el.scrollLeft = from.current.scroll - delta;
          else el.scrollTop = from.current.scroll - delta;
        }}
        onPointerUp={(e) => {
          box.current?.releasePointerCapture(e.pointerId);
          setDragging(false);
          // The click that ends a drag comes straight after this; once it has had its chance, forget the drag.
          requestAnimationFrame(() => { moved.current = false; });
        }}
        onPointerCancel={() => setDragging(false)}
        // A drag that ends over the picture must not also count as a click on it, which in a lightbox means closing it.
        onClickCapture={(e) => { if (moved.current) { moved.current = false; e.preventDefault(); e.stopPropagation(); } }}
      >
        <div className={horizontal ? "flex h-full w-max" : "w-full"}>
          <PanoImage src={src} alt={alt} horizontal={horizontal} onReady={centre} />
          {wrap && <PanoImage src={src} alt="" horizontal={horizontal} aria-hidden />}
        </div>
      </div>
      {children}
    </div>
  );
}

function PanoImage({ src, alt, horizontal, onReady, ...rest }: { src: string; alt: string; horizontal: boolean; onReady?: () => void } & React.ImgHTMLAttributes<HTMLImageElement>) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} draggable={false} onLoad={onReady} className={horizontal ? "h-full w-auto max-w-none" : "w-full h-auto max-h-none"} {...rest} />;
}

/** The one-line invitation shown over a panorama, so nobody stares at a slice wondering where the rest went. */
export function PanoramaHint({ label }: { label: string }) {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSeen(true), 4000);
    return () => clearTimeout(t);
  }, []);
  if (seen) return null;
  return (
    <span className="pointer-events-none absolute left-1/2 bottom-2 -translate-x-1/2 rounded-full bg-black/60 text-white text-xs px-3 py-1 whitespace-nowrap">
      {label} · drag to look around
    </span>
  );
}
