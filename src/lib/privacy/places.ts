import { cache } from "react";
import { db } from "@/lib/db";
import { placeForVisitors, trackForViewer, type PrivatePlace } from "./visitors";

/**
 * The admin's private places (see `visitors.ts`), read once per request. A handful of rows at most, so a request
 * that sends a visitor anything placed simply asks for them.
 */
export const loadPrivatePlaces = cache(async (): Promise<PrivatePlace[]> => {
  const rows = await db.privatePlace.findMany({ select: { lat: true, lng: true, radiusM: true }, orderBy: { createdAt: "asc" } });
  return rows;
});

/** Photographs as a visitor is sent them: any taken inside a private place loses its spot and its place name. */
export async function placesForViewer<T extends { lat: number | null; lng: number | null; placeName?: string | null }>(photos: T[], member: boolean): Promise<T[]> {
  if (member || !photos.length) return photos;
  const places = await loadPrivatePlaces();
  if (!places.length) return photos;
  return photos.map((p) => placeForVisitors(p, places));
}

/**
 * Activities as an activity page, card or timeline hands them on: for anybody but a member, each track's line
 * trimmed (its ends, and anything inside a private place) and its health figures gone (see `trackForViewer`).
 */
export async function activitiesForViewer<T extends { track: { simplified: unknown; stats: object | null } | null }>(activities: T[], member: boolean): Promise<T[]> {
  if (member || !activities.some((a) => a.track)) return activities;
  const places = await loadPrivatePlaces();
  return activities.map((a) => ({ ...a, track: trackForViewer(a.track, false, places) }));
}
