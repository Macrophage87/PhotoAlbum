"use client";

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

/** How far "Bigger" goes, and how much each press adds. */
export const ZOOM_MAX = 4;
const ZOOM_STEP = 1.5;
/** A double tap or double click goes this far in, and back out. */
const ZOOM_TAP = 2.5;
/** How far a finger has to travel sideways, at normal size, to mean "the next photo". */
const SWIPE_PX = 60;

/** The next size up or down from `scale`, kept between normal size and `ZOOM_MAX`. */
export function nextZoom(scale: number, dir: "in" | "out" | "reset"): number {
  if (dir === "reset") return 1;
  const s = dir === "in" ? scale * ZOOM_STEP : scale / ZOOM_STEP;
  return Math.min(ZOOM_MAX, Math.max(1, Math.abs(s - 1) < 0.05 ? 1 : s));
}

/** How far a picture `scale` times its size may be moved before its edge comes away from the frame's. */
export function clampOffset(o: { x: number; y: number }, scale: number, size: { w: number; h: number }): { x: number; y: number } {
  const mx = (size.w * (scale - 1)) / 2;
  const my = (size.h * (scale - 1)) / 2;
  return { x: Math.max(-mx, Math.min(mx, o.x)), y: Math.max(-my, Math.min(my, o.y)) };
}

type Gesture =
  | { kind: "pan"; x0: number; y0: number; x: number; y: number; from: { x: number; y: number } }
  | { kind: "pinch"; d0: number; s0: number };

/**
 * A photograph in the viewer that can be made bigger: by pinching or double-tapping on a phone, by double-clicking
 * or the + and − keys on a computer, and by the "Bigger" and "Smaller" buttons on every screen, since a gesture
 * nobody has shown you is a gesture you do not know. Once bigger it is dragged around; at normal size a sideways
 * swipe moves to the next or previous photo.
 */
export function ZoomableImage({ src, alt, onSwipe }: { src: string; alt: string; onSwipe?: (dir: "prev" | "next") => void }) {
  const frame = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [scale, setScaleNow] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<Gesture | null>(null);
  const lastTap = useRef(0);
  // A touch screen also sends a double-click after a double tap: the tap already zoomed, so that one is let go.
  const lastPointer = useRef("mouse");

  useEffect(() => {
    const el = frame.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const setScale = (s: number) => {
    const n = Math.min(ZOOM_MAX, Math.max(1, s));
    setScaleNow(n);
    setOffset((o) => clampOffset(o, n, size));
  };
  const zoom = (dir: "in" | "out" | "reset") => setScale(nextZoom(scale, dir));

  // + and − on the keyboard, except while typing in the details beside the picture.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.("input, textarea, select, [contenteditable]")) return;
      const dir = e.key === "+" || e.key === "=" ? "in" : e.key === "-" || e.key === "_" ? "out" : e.key === "0" ? "reset" : null;
      if (!dir) return;
      e.preventDefault();
      setScaleNow((s) => {
        const n = nextZoom(s, dir);
        setOffset((o) => clampOffset(o, n, size));
        return n;
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [size]);

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    lastPointer.current = e.pointerType;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const ps = [...pointers.current.values()];
    if (ps.length === 2) gesture.current = { kind: "pinch", d0: Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y) || 1, s0: scale };
    else if (ps.length === 1) gesture.current = { kind: "pan", x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, from: offset };
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (g?.kind === "pinch") {
      const ps = [...pointers.current.values()];
      if (ps.length >= 2) setScale((g.s0 * Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y)) / g.d0);
    } else if (g?.kind === "pan") {
      g.x = e.clientX;
      g.y = e.clientY;
      if (scale > 1) setOffset(clampOffset({ x: g.from.x + g.x - g.x0, y: g.from.y + g.y - g.y0 }, scale, size));
    }
  };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(e.pointerId)) return;
    const g = gesture.current;
    if (pointers.current.size > 0) {
      // One finger lifted from a pinch: the other carries on as a drag from where it is.
      const [p] = [...pointers.current.values()];
      gesture.current = { kind: "pan", x0: p.x, y0: p.y, x: p.x, y: p.y, from: offset };
      return;
    }
    gesture.current = null;
    if (g?.kind !== "pan") return;
    const dx = g.x - g.x0;
    const dy = g.y - g.y0;
    if (scale === 1 && onSwipe && Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.5) {
      onSwipe(dx < 0 ? "next" : "prev");
      return;
    }
    // A double tap on a touch screen (a mouse has double-click, below).
    if (e.pointerType !== "mouse" && Math.hypot(dx, dy) < 10) {
      const now = Date.now();
      if (now - lastTap.current < 320) {
        lastTap.current = 0;
        setScale(scale > 1 ? 1 : ZOOM_TAP);
      } else lastTap.current = now;
    }
  };

  const bigger = scale > 1;
  return (
    <div className="relative h-full w-full">
      <div
        ref={frame}
        className={`absolute inset-0 overflow-hidden touch-none select-none ${bigger ? "cursor-grab active:cursor-grabbing" : ""}`}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onDoubleClick={() => lastPointer.current === "mouse" && setScale(bigger ? 1 : ZOOM_TAP)}
        data-testid="lightbox-zoom"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt={alt}
          draggable={false}
          className="h-full w-full object-contain"
          style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`, transformOrigin: "center" }}
        />
      </div>
      <div className="absolute bottom-2 right-2 flex gap-2" data-print="hide">
        <button type="button" onClick={() => zoom("out")} disabled={!bigger} className="inline-flex min-h-12 min-w-12 items-center justify-center rounded-theme bg-black/70 px-3 text-base font-medium text-white hover:bg-black/85 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white" data-testid="zoom-out">
          Smaller
        </button>
        <button type="button" onClick={() => zoom("in")} disabled={scale >= ZOOM_MAX} className="inline-flex min-h-12 min-w-12 items-center justify-center rounded-theme bg-black/70 px-3 text-base font-medium text-white hover:bg-black/85 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white" data-testid="zoom-in">
          Bigger
        </button>
      </div>
    </div>
  );
}
