"use client";

import { useState } from "react";
import { StaticMapTile } from "./StaticMapTile";

/**
 * The little map beside a photograph, drawn at once for a member and only when asked for anybody else. Drawing it
 * fetches map pictures from the tile provider (OpenStreetMap unless the album says otherwise) centred on where the
 * photograph was taken, from the reader's own browser; a visitor browsing a shared trip with the details open would
 * otherwise tell the provider where every photograph was taken, one after another, without having asked to see a map.
 */
export function MapOnRequest({ lat, lng, height, member }: { lat: number; lng: number; height: number; member: boolean }) {
  const [shown, setShown] = useState(member);
  if (shown) return <StaticMapTile lat={lat} lng={lng} height={height} />;
  return (
    <button type="button" onClick={() => setShown(true)} className="min-h-12 w-full rounded border border-white/40 px-3 text-sm hover:bg-white/10" data-testid="show-photo-map">
      Show on a map
    </button>
  );
}
