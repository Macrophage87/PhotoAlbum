"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { MapOnRequest } from "@/components/map/MapOnRequest";
import { PlaceEditor, PlaceProvenance } from "./PlaceEditor";
import { mapThemeOf } from "@/lib/map/theme";
import { getTheme } from "@/themes";
import { resetPhotoDateToCamera, setPhotoDate } from "@/app/photos/[id]/actions";
import { DateTroubleshooter } from "./DateTroubleshooter";
import type { PhotoInfo } from "@/app/api/photos/[id]/info/route";
import { FavouriteButton } from "@/components/favourites/FavouriteButton";
import { offsetMinutesInZone } from "@/lib/time/local-day";
import { PhotoComments } from "./PhotoComments";

const SOURCE_LABEL: Record<string, string> = { EXIF_OFFSET: "from the camera", EXIF_TZLOOKUP: "from the camera", TRIP_TZ: "from the camera, in the trip's zone", SIDECAR: "from Google Photos", FILE_NAME: "from the file name", EXIF_CREATED: "from the file\u2019s created-date tag, which may be when it was edited", FILE_MTIME: "from the file's modified time", UPLOAD_TIME: "the time it was added to the album" };

/** "set by Grandma Jo" where the album knows whose choice it was, "set by a family member" where it does not. */
function dateSourceLabel(source: string, setBy: string | null): string {
  if (source !== "MANUAL") return SOURCE_LABEL[source] ?? source;
  return setBy ? `set by ${setBy}` : "set by a family member";
}

/** "Wed, Aug 12, 2025 · 3:04 PM" in the item's own zone, from the instant and its offset. */
export function formatTaken(takenAt: string, tzOffsetMin: number | null): string {
  const d = new Date(new Date(takenAt).getTime() + (tzOffsetMin ?? 0) * 60_000);
  return d.toLocaleString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

/** The offset its clock is read on: its own when known, else the trip's zone at that moment (as the details page and setPhotoDate do), else UTC. */
function clockOffset(takenAt: string, tzOffsetMin: number | null, timezone: string | null): number {
  return tzOffsetMin ?? offsetMinutesInZone(new Date(takenAt), timezone ?? "UTC");
}

/** The value a datetime-local input wants: the wall-clock time in the item's zone. */
export function wallInputValue(takenAt: string, tzOffsetMin: number | null): string {
  return new Date(new Date(takenAt).getTime() + (tzOffsetMin ?? 0) * 60_000).toISOString().slice(0, 16);
}

/**
 * The panel beside a lightbox image: date, place, who is in it, caption and description, with date editing for whoever
 * may change it, downloads, and a link to its own page for every member.
 */
export function LightboxInfo({ photoId, share }: { photoId: string; share?: { token: string; kind: string } | null }) {
  const [info, setInfo] = useState<PhotoInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const [editingDate, setEditingDate] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // On a share page the panel shows what anybody holding the link sees, even to a member previewing it.
  const onSharePage = usePathname()?.startsWith("/share/") ?? false;

  // The lightbox mounts this panel afresh per photo (keyed by id), so there is no state to reset here.
  useEffect(() => {
    let live = true;
    const q = new URLSearchParams(share ? { share: share.token, kind: share.kind } : {});
    if (onSharePage) q.set("view", "share");
    const qs = q.toString();
    fetch(`/api/photos/${photoId}/info${qs ? `?${qs}` : ""}`, { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: PhotoInfo) => { if (live) setInfo(j); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [photoId, share, onSharePage]);

  if (failed) return null;
  if (!info) return <div className="text-white/75 text-base p-4" aria-busy="true">Loading…</div>;

  const apply = (fn: () => Promise<{ ok: true; takenAt: string; tzOffsetMin: number; source: string; setBy: string | null } | { ok: false; message: string }>) =>
    start(async () => {
      setMessage(null);
      const r = await fn();
      if (!r.ok) { setMessage(r.message); return; }
      setInfo((prev) => (prev ? { ...prev, takenAt: r.takenAt, tzOffsetMin: r.tzOffsetMin, takenAtSource: r.source, dateSetBy: r.setBy } : prev));
      setEditingDate(false);
    });

  return (
    <div className="text-base text-white/90 space-y-4 p-4" data-testid="lightbox-info">
      {/* First in the panel, so on a phone — where the panel is the lower half of the screen — it is in view without
          scrolling, beside the picture it is about. Members only: a favourite belongs to a person. */}
      {info.favourite && (
        <div className="-ml-1.5">
          <FavouriteButton kind="photo" id={info.id} initial={info.favourite} dark withLabel />
        </div>
      )}
      {info.title && <h2 className="text-xl font-semibold leading-snug">{info.title}</h2>}
      {/* Who is in it, for every member and not only whoever uploaded it: the names its own page shows. */}
      {info.people && info.people.length > 0 && (
        <div data-testid="lightbox-people">
          <div className="text-white/75 text-sm">Who is in it</div>
          <ul className="mt-1 flex flex-wrap gap-2">
            {info.people.map((p) => (
              <li key={p.id}>
                <Link href={`/people/${p.id}`} className="inline-flex min-h-11 items-center rounded-full bg-white/15 px-3 text-base text-white hover:bg-white/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white">{p.name}</Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <div className="text-white/75 text-sm">Date</div>
        {info.takenAt ? (
          <p>
            <time dateTime={info.takenAt}>{formatTaken(info.takenAt, clockOffset(info.takenAt, info.tzOffsetMin, info.timezone))}</time>
            {info.takenAtSource && <span className="block text-white/70 text-sm">{dateSourceLabel(info.takenAtSource, info.dateSetBy)}</span>}
          </p>
        ) : (
          <p className="text-white/60">Unknown</p>
        )}
        {info.editable && !editingDate && (
          <div className="flex flex-wrap items-center gap-x-3 mt-1">
            <button type="button" className="text-xs underline underline-offset-2 text-white/70 hover:text-white" onClick={() => setEditingDate(true)}>Change date</button>
            {/* The same reckoning as the details page: every witness to the date, and a way to take one of them. */}
            <DateTroubleshooter photoId={info.id} dark onApplied={(next) => setInfo((prev) => (prev ? { ...prev, takenAt: next.takenAt, tzOffsetMin: next.tzOffsetMin, takenAtSource: next.source, dateSetBy: next.setBy } : prev))} />
          </div>
        )}
        {info.editable && editingDate && (
          <form className="mt-2 space-y-2" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); apply(() => setPhotoDate(info.id, fd)); }}>
            <input type="datetime-local" name="takenAt" aria-label="Date taken" defaultValue={info.takenAt ? wallInputValue(info.takenAt, clockOffset(info.takenAt, info.tzOffsetMin, info.timezone)) : ""} required className="h-8 rounded px-2 bg-white text-black [color-scheme:light] text-sm w-full" />
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={pending} className="px-2 py-1 rounded bg-white text-black text-xs font-medium disabled:opacity-60">Save date</button>
              <button type="button" disabled={pending} onClick={() => apply(() => resetPhotoDateToCamera(info.id))} className="px-2 py-1 rounded border border-white/40 text-xs hover:bg-white/10 disabled:opacity-60">Use camera date</button>
              <button type="button" onClick={() => { setEditingDate(false); setMessage(null); }} className="px-2 py-1 text-xs text-white/70 hover:text-white">Cancel</button>
            </div>
            <p className="text-white/50 text-xs">The time is read in the photo&apos;s own zone. The camera date is what the file itself says.</p>
            <DateTroubleshooter photoId={info.id} dark onApplied={(next) => { setEditingDate(false); setInfo((prev) => (prev ? { ...prev, takenAt: next.takenAt, tzOffsetMin: next.tzOffsetMin, takenAtSource: next.source, dateSetBy: next.setBy } : prev)); }} />
          </form>
        )}
        {message && <p role="alert" className="text-xs text-amber-300 mt-1">{message}</p>}
      </div>
      {(info.lat !== null && info.lng !== null) || info.editable ? (
        <div>
          <div className="text-white/75 text-sm mb-1">Place</div>
          {/* Anybody outside the family asks for the map first: drawing it tells the tile provider where this was. */}
          {info.lat !== null && info.lng !== null && <MapOnRequest key={info.id} lat={info.lat} lng={info.lng} height={150} member={info.comments} />}
          {info.placeName && <p className="text-white/85 mt-1" data-testid="lightbox-place-name">{info.placeName}</p>}
          {info.trip && info.lat !== null && <p className="text-white/60 text-xs mt-1">On <Link href={`/trips/${info.trip.slug}/map`} className="underline underline-offset-2 hover:text-white" onClick={(e) => e.stopPropagation()}>{info.trip.title}</Link></p>}
          {/* A guessed pin says so to everyone who can see it; a member gets the same words inside the editor, with a way to accept it. */}
          {!info.editable && info.placeEstimate && (
            <div className="mt-1">
              <p className="text-white/60 text-xs">Estimated from the photo</p>
              <PlaceProvenance estimate={info.placeEstimate} muted="text-white/50" />
            </div>
          )}
          {/* The name is printed once, above: the editor adds only the coordinates and where they came from. */}
          {info.editable && (
            <div className="mt-2">
              <PlaceEditor photoId={info.id} initial={info.lat !== null && info.lng !== null ? { lat: info.lat, lng: info.lng } : null} gpsSource={info.gpsSource} setBy={info.placeSetBy} placeName={info.placeName} showName={false} estimate={info.placeEstimate} theme={mapThemeOf(getTheme(info.themeKey))} dark onSaved={(v) => setInfo((prev) => (prev ? { ...prev, lat: v.lat, lng: v.lng, gpsSource: v.gpsSource, placeSetBy: v.setBy, placeName: v.placeName } : prev))} />
            </div>
          )}
        </div>
      ) : null}
      {info.description && (
        <div>
          <div className="text-white/75 text-sm">Description</div>
          <p className="text-white/85 whitespace-pre-line">{info.description}</p>
        </div>
      )}
      {info.uneditedUrl && (
        <p className="text-white/60 text-xs">
          Cropped or color-corrected here.{" "}
          <a href={info.uneditedUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-white" onClick={(e) => e.stopPropagation()}>See the original</a>
        </p>
      )}
      {info.uploadedBy && <p className="text-white/70 text-sm">Uploaded by {info.uploadedBy}</p>}
      {/* Members only: the info route says no to a visitor, a share link's holder and a member previewing a share page. */}
      {info.comments && <PhotoComments photoId={info.id} dark />}
      {/* One photo to keep, email or print: a JPEG any computer opens, and the file exactly as it was sent. */}
      {(info.downloadUrl || info.originalFileUrl) && (
        <div className="flex flex-wrap gap-2" data-print="hide">
          {info.downloadUrl && <a href={info.downloadUrl} download className="inline-flex min-h-12 items-center rounded-theme bg-white/15 px-4 text-base font-medium text-white hover:bg-white/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white" data-testid="lightbox-download">Download</a>}
          {info.originalFileUrl && <a href={info.originalFileUrl} download className="inline-flex min-h-12 items-center rounded-theme px-4 text-base text-white/90 underline underline-offset-2 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white" data-testid="lightbox-download-original">Download original</a>}
        </div>
      )}
      {/* Its own page, for every member: who is in it, its comments, and Move to trash are all there. Whoever may
          change it reads it as the place to do that. */}
      {info.comments && (
        <div data-print="hide">
          <Link href={`/photos/${info.id}`} className="inline-flex min-h-12 items-center rounded-theme bg-white/15 px-4 text-base font-medium text-white hover:bg-white/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white" data-testid={info.editable ? "lightbox-edit" : "lightbox-more"}>
            {info.editable ? "Edit details" : "More about this photo"}
          </Link>
        </div>
      )}
    </div>
  );
}
