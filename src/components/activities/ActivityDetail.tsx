import { TZDate } from "@date-fns/tz";
import { format } from "date-fns";
import type { ActivityType } from "@/generated/prisma/enums";
import type { PhotoCard } from "@/lib/photos/queries";
import type { ViewerUser } from "@/lib/auth/viewer";
import { ACTIVITY_LABEL } from "@/lib/activities/types";
import { formatDateTime, formatLocalTime } from "@/lib/time/format";
import { getTheme } from "@/themes";
import { mapThemeOf } from "@/lib/map/theme";
import { ActivityTypeIcon } from "./ActivityTypeIcon";
import { ActivityForm } from "./ActivityForm";
import { StatsGrid, type StatsLike } from "./StatsGrid";
import { ActivityMapSection } from "./ActivityMapSection";
import { PhotoGrid } from "@/components/photos/PhotoGrid";
import { ActivityGallery } from "./ActivityGallery";
import { DescriptionEditor } from "@/components/descriptions/DescriptionEditor";
import { toGridPhoto } from "@/components/photos/toGrid";
import { Button, Card, ConfirmSubmitButton } from "@/components/ui";
import { ActivityUploader } from "./ActivityUploader";
import { ShareBar } from "@/components/share/ShareBar";
import { TakeWindow } from "@/components/photos/TakeWindow";
import { readableContainerDescription } from "@/lib/photos/readable-text";
import type { UploadByteLimits } from "@/lib/media/limits";
import { REPLACE_LINK_CONFIRM, STOP_SHARING_CONFIRM } from "@/lib/share/confirm-words";

export type ActivityDetailData = {
  id: string;
  title: string;
  type: ActivityType;
  startTime: Date;
  endTime: Date;
  description: string | null;
  /** Read through `readableContainerDescription`: members only when set. */
  descriptionMembersOnly: boolean;
  track: { id: string; simplified: unknown; stats: StatsLike | null } | null;
  participants: { id: string }[];
};

type EditProps = {
  editable: true;
  editing: boolean;
  /** The family, so the edit form can say who was on this outing. */
  members: { id: string; label: string }[];
  updateAction: (prev: never, fd: FormData) => Promise<never>;
  deleteAction: (fd: FormData) => Promise<void>;
};
type ReadOnlyProps = { editable: false };

/**
 * The link to this one activity, for whoever arranges the trip. Making a link again replaces it, which is how an
 * old one is retired.
 */
/** `cover`: where to choose the picture the link comes up with, and a thumbnail of the one it comes up with now. */
export type ActivityShare = { url: string | null; enable: () => Promise<void>; disable: () => Promise<void>; cover?: { href: string; thumbUrl: string | null } };

/** Shared body of the activity page for members (editable) and shared/public viewers. */
export function ActivityDetail({ trip, activity, photos, upload, share, save, describe, shareDescription, strangersCanOpen = true, member = null, ...mode }: { /** `slug` is null on an activity's own link when its trip is not public: nothing of the trip goes to that page. */ trip: { slug: string | null; timezone: string; themeKey: string }; activity: ActivityDetailData; photos: PhotoCard[]; /** A signed-in member, who reads the members-only layer of each tile (see `toGridPhoto`); null for anybody else. */ member?: Pick<ViewerUser, "id" | "role"> | null; /** Members only: what adding photos straight to this activity needs — the uploader's limits, and everything taken during it. */ upload?: { maxClipSeconds: number; maxBytes: UploadByteLimits; annotationActive: boolean; added?: number | null; during?: { count: number; elsewhere: number; when: string; take: () => Promise<{ added: number; elsewhere: number }> } }; /** Whoever arranges the trip: the link to this activity, and the means to make or withdraw it. */ share?: ActivityShare; /** Write the description by hand. Absent for anyone who may not arrange the trip; they read what is there. */ save?: (text: string) => Promise<void>; /** Ask the helper to write it, with whatever is in the box as a note. Absent when the helper is off, or for anyone who may not arrange the trip. */ describe?: (note: string) => Promise<string>; /** Show the description to everyone who may open this activity, or keep it for the family. */ shareDescription?: (everyone: boolean) => Promise<void>; /** Whether anybody outside the family can open this activity: its trip is not private, or it has a link. */ strangersCanOpen?: boolean; } & (EditProps | ReadOnlyProps)) {
  const toLocalInput = (d: Date) => format(new TZDate(d, trip.timezone), "yyyy-MM-dd'T'HH:mm");
  const editing = mode.editable && mode.editing;
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-sm text-muted">
            <ActivityTypeIcon type={activity.type} />
            <span>{ACTIVITY_LABEL[activity.type]}</span>
          </div>
          <h2 className="font-display text-2xl sm:text-3xl font-semibold mt-1">{activity.title}</h2>
          <p className="text-muted mt-1">
            {formatDateTime(activity.startTime, trip.timezone)} – {formatLocalTime(activity.endTime, { timezone: trip.timezone })}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {/* An afternoon's walk is the piece of a trip worth sending on its own: its own link, which opens this
              and nothing else of the trip, whatever the trip's own visibility is. */}
          {share &&
            (share.url ? (
              <div className="flex items-center gap-2" data-testid="activity-shared">
                <ShareBar url={share.url} what="activity" />
                {/* Both end the link already sent out, for good: asked about first. */}
                <form action={share.enable}>
                  <ConfirmSubmitButton variant="ghost" size="sm" confirmMessage={REPLACE_LINK_CONFIRM} data-testid="activity-share-rotate">Replace the link</ConfirmSubmitButton>
                </form>
                <form action={share.disable}>
                  <ConfirmSubmitButton variant="ghost" size="sm" confirmMessage={STOP_SHARING_CONFIRM} data-testid="activity-share-off">Stop sharing</ConfirmSubmitButton>
                </form>
              </div>
            ) : (
              <form action={share.enable}>
                <Button type="submit" variant="secondary" size="sm" data-testid="activity-share-on">Share this activity</Button>
              </form>
            ))}
          {/* The picture a shared link comes up with, and the way to choose it, beside the link itself. */}
          {share?.cover && (
            <a href={share.cover.href} className="inline-flex items-center gap-1.5 text-sm text-primary underline-offset-2 hover:underline" data-testid="activity-cover-link" title="The picture a shared link comes up with">
              {share.cover.thumbUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={share.cover.thumbUrl} alt="" className="w-7 h-7 rounded object-cover border border-border" />
              )}
              Cover photo
            </a>
          )}
          {mode.editable && !editing && (
            <a href="?edit=1" className="text-sm text-primary underline-offset-2 hover:underline">
              Edit
            </a>
          )}
        </div>
      </div>

      {mode.editable && editing ? (
        <Card className="p-5 max-w-2xl space-y-6">
          <ActivityForm
            action={mode.updateAction as never}
            submitLabel="Save"
            timezone={trip.timezone}
            initial={{ title: activity.title, type: activity.type, start: toLocalInput(activity.startTime), end: toLocalInput(activity.endTime), description: activity.description ?? "", participants: activity.participants.map((p) => p.id) }}
            members={mode.members}
          />
          <form action={mode.deleteAction} className="border-t border-border pt-4 space-y-2">
            {activity.track && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="deleteTrack" /> Also delete its track
              </label>
            )}
            <ConfirmSubmitButton variant="danger" size="sm" confirmMessage={`Delete "${activity.title}"? Photos stay on the trip. This cannot be undone.`}>
              Delete activity
            </ConfirmSubmitButton>
          </form>
        </Card>
      ) : (
        /* Written by hand or by the helper, in the same box either way, and editable afterwards whichever it was. */
        <DescriptionEditor what="activity" description={readableContainerDescription(activity, member !== null)} save={save} describe={describe} membersOnly={member !== null && activity.descriptionMembersOnly} share={shareDescription} strangersCanOpen={strangersCanOpen} />
      )}

      {activity.track?.stats && (
        <Card className="p-5">
          <StatsGrid stats={activity.track.stats} type={activity.type} />
        </Card>
      )}

      {activity.track && <ActivityMapSection trackId={activity.track.id} activityId={activity.id} type={activity.type} theme={mapThemeOf(getTheme(trip.themeKey))} member={member !== null || mode.editable} />}

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display text-lg font-semibold">
            {photos.length} photo{photos.length === 1 ? "" : "s"}
          </h3>
          {upload && (
            // Started afresh once something has been added, so the choices close and the notice below says what happened.
            <ActivityUploader
              key={`added-${upload.added ?? "none"}`}
              activityId={activity.id}
              maxClipSeconds={upload.maxClipSeconds}
              maxBytes={upload.maxBytes}
              annotationActive={upload.annotationActive}
              pickHref={`/trips/${trip.slug ?? ""}/activities/${activity.id}/add`}
              takeAll={
                upload.during && (
                  <TakeWindow
                    kind="activity"
                    count={upload.during.count}
                    elsewhere={upload.during.elsewhere}
                    label={`Add all ${upload.during.count} photo${upload.during.count === 1 ? "" : "s"} taken during it (${upload.during.when})`}
                    confirmText={`Put all ${upload.during.count} photo${upload.during.count === 1 ? "" : "s"} taken between ${upload.during.when} on ${activity.title}?`}
                    doneHref={`/trips/${trip.slug ?? ""}/activities/${activity.id}`}
                    action={upload.during.take}
                    testId="activity-window"
                  />
                )
              }
            />
          )}
        </div>
        {upload?.added != null && (
          <p role="status" className="text-sm rounded-theme bg-emerald-50 border border-emerald-200 text-emerald-900 p-3" data-testid="activity-added">
            {upload.added === 0 ? "Nothing was added: only your own photos, or anyone's for an admin, can be moved." : `${upload.added} photo${upload.added === 1 ? "" : "s"} added to this activity.`}
          </p>
        )}
        {mode.editable ? (
          <ActivityGallery photos={photos.map((p) => toGridPhoto(p, null, member))} emptyMessage={upload ? "Nothing here yet. Photos taken during these hours arrive on their own; anything else can be added above." : "No photos on this activity yet."} />
        ) : (
          <PhotoGrid photos={photos.map((p) => toGridPhoto(p, null, member))} emptyMessage="No photos on this activity yet." />
        )}
      </section>
    </div>
  );
}
