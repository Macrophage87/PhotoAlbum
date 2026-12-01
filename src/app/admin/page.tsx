import { setMemberWeeklyEmail } from "./digest-actions";
import Link from "next/link";
import { db } from "@/lib/db";
import { duplicateGroups } from "@/lib/photos/duplicates";
import { photoUrl } from "@/lib/photos/urls";
import { DuplicatesPanel } from "@/components/admin/DuplicatesPanel";
import { env } from "@/lib/env";
import { getViewer, requireAdmin } from "@/lib/auth/viewer";
import { AppShell, Container } from "@/components/layout/AppShell";
import { InviteForm } from "@/components/admin/InviteForm";
import { Badge, Button, Card, ConfirmSubmitButton } from "@/components/ui";
import { finishDeletingTrip, removeMember, revokeInvite, setAlbumNameCheck, setRole } from "./actions";
import { MemberSignIns } from "./MemberSignIns";
import { linkKeyFromDatabase } from "@/lib/security/link-key";
import { NameCheckChoice } from "@/components/people/NameCheckChoice";
import { setMemberName } from "@/app/account/actions";
import { AnnotationAdmin } from "@/components/annotation/AnnotationAdmin";
import { annotationGates } from "@/lib/annotation/eligibility";
import { actualSpend } from "@/lib/annotation/pricing";
import { faceGates } from "@/lib/people/gates";
import { petGates } from "@/lib/pets/gates";
import { faceCounts, needsDecision } from "@/lib/people/queries";
import { withdrawalDue, withdrawalNotice, withdrawalReason } from "@/lib/people/forget";
import { FacesAdmin } from "@/components/people/FacesAdmin";
import { allowForgottenName, allowForgottenNameTyped, decideIndexing } from "@/app/people/actions";
import { forgetKeyState, forgottenNameLabel, forgottenNames } from "@/lib/people/tombstone";
import { isMinor } from "@/lib/people/consent";
import { TakeoutAdmin } from "@/components/admin/TakeoutAdmin";
import { inboxDir, listArchives } from "@/lib/takeout/inbox";
import { closeDeadImports } from "@/lib/takeout/import";
import { unreviewedFromRun } from "@/lib/takeout/review";
import { visitorStats } from "@/lib/visits/stats";
import { VisitorStats } from "@/components/admin/VisitorStats";
import { OrphanFoldersAdmin } from "@/components/admin/OrphanFoldersAdmin";
import { StorageIdentityNotice } from "@/components/admin/StorageIdentityNotice";
import { HEARTBEAT_STALE_MS, installIdentity, rebindBlockedUntil, utcStamp } from "@/lib/storage/identity";
import { QUARANTINE_KEEP_MS, quarantineContents } from "@/lib/storage/sweep";
import { PrivatePlacesAdmin } from "@/components/admin/PrivatePlacesAdmin";
import { listPrivatePlaces } from "@/lib/privacy/manage";
import { LeaveRequestsAdmin } from "@/components/admin/LeaveRequestsAdmin";
import { leaveRequests } from "@/lib/account/leave";
import { systemStatus } from "@/lib/health/status";
import { SystemStatusPanel } from "@/components/admin/SystemStatusPanel";
import { mismatchesEverywhere } from "@/lib/trips/mismatch-facts";

export const metadata = { title: "Admin" };

export default async function AdminPage({ searchParams }: PageProps<"/admin">) {
  const me = await requireAdmin("/admin");
  // How far back the visitor panel looks. Anything else in the address bar means the usual month.
  const askedDays = Number((await searchParams).days);
  const visits = await visitorStats([7, 30, 90].includes(askedDays) ? askedDays : 30);
  const viewer = await getViewer();
  const trashed = await db.photo.count({ where: { trashedAt: { not: null } } });
  const [notesUnread, notesTotal] = await Promise.all([db.visitorNote.count({ where: { readAt: null } }), db.visitorNote.count()]);
  const [members, invites, deleting] = await Promise.all([
    db.user.findMany({ orderBy: { createdAt: "asc" }, include: { _count: { select: { photos: true, trips: true } } } }),
    db.invite.findMany({ where: { acceptedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" }, include: { invitedBy: { select: { email: true, name: true } } } }),
    // Trips too big to delete inside the request, and any a restart interrupted: the worker is letting go of them.
    db.trip.findMany({ where: { deletingAt: { not: null } }, orderBy: { deletingAt: "asc" }, select: { id: true, title: true, _count: { select: { photos: true } } } }),
  ]);
  const smtp = Boolean(env().SMTP_HOST);
  const fg = await faceGates();
  const pg = petGates();
  const animalCounts = { sightings: await db.animalDetection.count(), confirmed: await db.animalDetection.count({ where: { status: "CONFIRMED" } }) };
  const [counts, decisions, withdrawn] = await Promise.all([
    faceCounts(fg.retentionDays),
    needsDecision(),
    // Whose naming the album switched off by itself, for want of evidence they are adults: admins decide what next.
    db.person.findMany({ where: { namingWithdrawnAt: { not: null } }, orderBy: { name: "asc" }, select: { id: true, name: true, namingWithdrawnAt: true, birthday: true, adultAttestedAt: true, adultConfirmedAt: true } }),
  ]);
  const [forgetKey, forgotten, pendingForgets] = await Promise.all([forgetKeyState(), forgottenNames(), db.person.count({ where: { forgetPendingAt: { not: null } } })]);
  const [gates, batches] = await Promise.all([
    annotationGates(),
    db.annotationBatch.findMany({ where: { parentId: null }, orderBy: { createdAt: "desc" }, take: 8 }),
  ]);
  // Names for the handful of scopes the run history actually mentions, rather than a list of everything there is.
  const scopes = batches.map((b) => b.scope as { kind?: string; tripId?: string; collectionId?: string });
  const [tripOptions, collectionOptions] = await Promise.all([
    db.trip.findMany({ where: { id: { in: scopes.map((s) => s.tripId).filter((v): v is string => Boolean(v)) } }, select: { id: true, title: true } }),
    db.collection.findMany({ where: { id: { in: scopes.map((s) => s.collectionId).filter((v): v is string => Boolean(v)) } }, select: { id: true, title: true } }),
  ]);
  const usageRows = await db.photo.findMany({ where: { annotationInputTokens: { not: null } }, select: { annotationModel: true, annotationInputTokens: true, annotationCacheReadTokens: true, annotationCacheWriteTokens: true, annotationOutputTokens: true, annotationBatched: true } });
  const spend = actualSpend(env().ANNOTATION_MODEL, usageRows.map((r) => ({ model: r.annotationModel, input: r.annotationInputTokens ?? 0, cacheRead: r.annotationCacheReadTokens ?? 0, cacheWrite: r.annotationCacheWriteTokens ?? 0, output: r.annotationOutputTokens ?? 0, batched: r.annotationBatched ?? false })));
  // Show each run whole: the row the admin started, then its continuation rows in order beneath it.
  const children = await db.annotationBatch.findMany({ where: { parentId: { in: batches.map((b) => b.id) } }, orderBy: { createdAt: "asc" } });
  const orderedBatches = batches.flatMap((origin) => [origin, ...children.filter((c) => c.parentId === origin.id)]);
  const describeScope = (scope: unknown) => {
    const s = scope as { kind: string; tripId?: string; collectionId?: string; from?: string; to?: string };
    if (s.kind === "trip") return `trip ${tripOptions.find((t) => t.id === s.tripId)?.title ?? s.tripId}`;
    if (s.kind === "collection") return `collection ${collectionOptions.find((c) => c.id === s.collectionId)?.title ?? s.collectionId}`;
    if (s.kind === "range") return `${s.from} to ${s.to}`;
    return "everything not yet described";
  };
  await closeDeadImports();
  const [archives, takeoutImports] = await Promise.all([listArchives(), db.takeoutImport.findMany({ orderBy: { startedAt: "desc" }, take: 10 })]);
  // How many of each finished run's photos still wait in the Unreviewed queue, so they can be marked in one step.
  const takeoutUnreviewed = await Promise.all(takeoutImports.map((i) => (i.status === "RUNNING" || i.imported === 0 ? 0 : db.photo.count({ where: unreviewedFromRun(i) }))));
  const memberName = (id: string | null) => { const m = id ? members.find((u) => u.id === id) : null; return m ? m.name || m.email : null; };
  // The same file in the album more than once, with one tile each to recognise them by.
  const dupeGroups = await duplicateGroups(60);
  const dupeLeaders = await db.photo.findMany({ where: { id: { in: dupeGroups.map((g) => g.ids[0]) } }, select: { id: true, originalName: true, status: true, updatedAt: true, imageVersion: true, renditions: true } });
  const byId = new Map(dupeLeaders.map((p) => [p.id, p]));
  const duplicateRows = dupeGroups.slice(0, 24).map((g) => {
    const lead = byId.get(g.ids[0]);
    return { contentHash: g.contentHash, ids: g.ids, name: lead?.originalName ?? "", thumbUrl: lead && lead.renditions ? photoUrl(lead, "thumb") : null };
  });
  // Whether this database and the storage folder are the same album's, and what the hourly check found in it.
  const [identity, rebindBlock, storageFindings, quarantine] = await Promise.all([
    installIdentity(),
    rebindBlockedUntil(),
    db.appSetting.findUnique({ where: { id: "app" }, select: { orphanFolderCount: true, orphanFolderSample: true, orphanFoldersCheckedAt: true } }),
    quarantineContents(),
  ]);
  const nameCheck = await db.appSetting.findUnique({ where: { id: "app" }, select: { nameCheck: true, nameCheckSetAt: true, nameCheckSetById: true } });
  const nameCheckBy = nameCheck?.nameCheckSetById ? members.find((m) => m.id === nameCheck.nameCheckSetById) : null;
  const unavailable = await db.photo.findMany({ where: { kind: "EXTERNAL_VIDEO", externalStatus: "UNAVAILABLE" }, orderBy: { externalCheckedAt: "desc" }, select: { id: true, title: true, externalUrl: true, externalCheckedAt: true } });

  const leaving = await leaveRequests();
  // Days filed on a trip that look like another trip's (lib/trips/mismatch): each is asked about on its trip's page.
  const wrongTrips = await mismatchesEverywhere();
  return (
    <AppShell viewer={viewer}>
      <Container className="py-10 max-w-4xl space-y-10">
        <SystemStatusPanel status={await systemStatus({ fresh: true })} />
        <section className="space-y-4">
          <div>
            <h1 className="font-display text-3xl font-semibold">Family members</h1>
            <p className="text-muted mt-1">Invite relatives by email. They sign in with a link, no password needed.</p>
            {!smtp && <p className="text-sm mt-2 rounded-theme bg-amber-50 border border-amber-200 text-amber-900 p-3">Email isn&apos;t configured (SMTP_HOST is empty), so invite and sign-in links are printed to the server log instead of being sent.</p>}
          </div>
          <Card className="p-5">
            <InviteForm />
          </Card>
        </section>

        {invites.length > 0 && (
          <section>
            <h2 className="font-display text-xl font-semibold mb-3">Pending invites</h2>
            <Card className="divide-y divide-border">
              {invites.map((i) => (
                <div key={i.id} className="flex items-center justify-between gap-3 p-3 text-sm">
                  <div>
                    <div className="font-medium">{i.email}</div>
                    <div className="text-muted">
                      {i.role === "ADMIN" ? "Admin" : "Member"} · invited by {i.invitedBy.name ?? i.invitedBy.email} · expires {i.expiresAt.toLocaleDateString("en-US")}
                    </div>
                  </div>
                  <form action={revokeInvite.bind(null, i.id)}>
                    <Button type="submit" variant="secondary" size="sm">Revoke</Button>
                  </form>
                </div>
              ))}
            </Card>
          </section>
        )}

        <section id="visitors" className="scroll-mt-4">
          <VisitorStats stats={visits} enabled={env().VISITOR_STATS_ENABLED} retentionDays={env().VISITOR_STATS_RETENTION_DAYS} />
        </section>

        {leaving.length > 0 && (
          <section id="leaving" className="scroll-mt-4">
            <h2 className="font-display text-xl font-semibold mb-3">Requests to leave</h2>
            <LeaveRequestsAdmin requests={leaving} />
          </section>
        )}

        <section id="private-places" className="scroll-mt-4">
          <h2 className="font-display text-xl font-semibold mb-1">Hide the area around home from visitors</h2>
          <PrivatePlacesAdmin places={await listPrivatePlaces()} />
        </section>

        <section>
          <h2 className="font-display text-xl font-semibold mb-1">AI descriptions</h2>
          <p className="text-sm text-muted mb-3">An AI helper (Anthropic&apos;s Claude) can describe each photo so it can be found by searching. It is off until both the operator flag and your opt-in here are set.</p>
          <AnnotationAdmin
            gates={{ envEnabled: gates.envEnabled, hasKey: gates.hasKey, optedInAt: gates.optedInAt?.toISOString() ?? null, active: gates.active }}
            model={gates.model}
            spend={spend} rawRetentionDays={env().ANNOTATION_RAW_RETENTION_DAYS} batches={orderedBatches.map((b) => ({ id: b.id, parentId: b.parentId, running: !b.parentId && !b.runEndedAt && !b.cancelRequestedAt && b.status !== "FAILED", marker: b.parentId && (b.anthropicBatchId.startsWith("failed-") || (b.status === "FAILED" && b.requested === 0)) ? (b.anthropicBatchId.endsWith("-retry") ? "restart" : "error") : null, canceled: b.canceled, skippedReasons: (b.skippedReasons as Record<string, number> | null) ?? null, status: b.status, requested: b.requested, succeeded: b.succeeded, errored: b.errored, skipped: b.skipped, createdAt: b.createdAt.toISOString(), endedAt: b.endedAt?.toISOString() ?? null, scope: describeScope(b.scope) }))}
          />
        </section>

        <section id="name-check" className="scroll-mt-4">
          <h2 className="font-display text-xl font-semibold mb-1">Names in shared words</h2>
          <p className="text-sm text-muted mb-3">For the whole album; a trip&apos;s creator can choose differently for that trip on its settings page. Collections follow this setting, and a photo shown in several places is checked by the strictest one.</p>
          <NameCheckChoice
            action={setAlbumNameCheck}
            current={nameCheck?.nameCheck ?? "STRICT"}
            changed={nameCheck?.nameCheckSetAt ? { by: nameCheckBy ? (nameCheckBy.name ?? nameCheckBy.email) : "a former member", at: nameCheck.nameCheckSetAt } : null}
            testId="album-name-check"
          />
        </section>

        <section>
          <h2 className="font-display text-xl font-semibold mb-1">Faces</h2>
          <p className="text-sm text-muted mb-3">Face detection runs on this server through the ML sidecar. It is off until both the operator flag and your opt-in here are set.</p>
          <FacesAdmin gates={{ sidecar: fg.sidecar, envEnabled: fg.envEnabled, optedInAt: fg.optedInAt?.toISOString() ?? null, active: fg.active, retentionDays: fg.retentionDays }} counts={{ ...counts, nextPurge: counts.nextPurge?.toISOString() ?? null }} />
          <p className="text-sm text-muted mt-3" data-testid="pet-gates">Pet spotting (animals, not faces; no opt-in needed): {pg.active ? `on, ${animalCounts.sightings} sighting${animalCounts.sightings === 1 ? "" : "s"} kept, ${animalCounts.confirmed} confirmed` : pg.sidecar ? "off (PET_MATCHING_ENABLED is false)" : "off (needs the ML sidecar)"}.</p>
          {forgetKey.problem && (
            <div className="mt-4 rounded-theme border border-red-300 bg-red-50 p-3 text-sm text-red-900" data-testid="forget-key-problem">
              <p className="font-medium">{forgetKey.paused ? "Forgetting and the AI helper are paused" : "Forgotten names are not protected properly"}</p>
              <p>{forgetKey.problem} {forgetKey.paused ? "Nobody can be forgotten, and nothing is sent to the AI helper, until it is put right." : ""} See FORGET_KEY in the deployment guide.</p>
            </div>
          )}
          {pendingForgets > 0 && (
            <div className="mt-4 rounded-theme border border-red-300 bg-red-50 p-3 text-sm text-red-900" data-testid="forgets-waiting">
              <p className="font-medium">{pendingForgets === 1 ? "1 person is" : `${pendingForgets} people are`} waiting to be forgotten</p>
              <p>They were switched off at once, but their names can only be forgotten for good once {forgetKey.invalid ? "FORGET_KEY, which is set but not valid, is put right (32 random bytes of base64: openssl rand -base64 32)" : "FORGET_KEY is set"}. It happens by itself when the worker next starts, or overnight.</p>
            </div>
          )}
          {forgotten.length > 0 && (
            <div className="mt-4 space-y-2 text-sm" data-testid="forgotten-names">
              <h3 className="font-medium">Forgotten names</h3>
              <p className="text-muted">The album keeps each forgotten name only as a code, and takes it out of anything sent to or written by the AI helper. If one turns out to be somebody else&apos;s too, or an everyday word, allow it again.</p>
              <ul className="space-y-1">
                {forgotten.map((f, i) => (
                  <li key={f.hash} className="flex flex-wrap items-center gap-2">
                    <span>{forgottenNameLabel(f, i, forgotten.length)}</span>
                    <form action={allowForgottenName.bind(null, f.hash)}>
                      <ConfirmSubmitButton size="sm" variant="secondary" confirmMessage="Allow this forgotten name again? The AI helper may then be told it and write it.">Allow this name again</ConfirmSubmitButton>
                    </form>
                  </li>
                ))}
              </ul>
              <form action={allowForgottenNameTyped} className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1">Or type the name <input name="name" className="h-8 rounded-theme border border-border bg-surface text-text [color-scheme:light] px-2" autoComplete="off" /></label>
                <ConfirmSubmitButton size="sm" variant="secondary" confirmMessage="Allow this name again if it is a forgotten one? The AI helper may then be told it and write it.">Allow it again if it is forgotten</ConfirmSubmitButton>
              </form>
            </div>
          )}
          {withdrawn.length > 0 && (
            <div className="mt-4 space-y-2 rounded-theme border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="naming-withdrawn">
              <h3 className="font-medium">Names no longer used</h3>
              <p>Nothing more is sent to the AI helper with these names, and what anybody outside the family can read has already lost them.</p>
              <ul className="space-y-1">
                {withdrawn.map((p) => (
                  <li key={p.id}>
                    <Link href={`/people/${p.id}`} className="font-medium underline">{p.name}</Link>{" "}
                    <span className="text-amber-800">— {withdrawalNotice(p.name, withdrawalReason(p), withdrawalDue(p.namingWithdrawnAt!))}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {decisions.length > 0 && (
            <div className="mt-4 space-y-3">
              <h3 className="font-medium">Needs a decision</h3>
              <p className="text-sm text-muted">Named by a member, or turned 18 recently: decide whether recognition is on. Nothing is matched until you do.</p>
              {decisions.map((p) => (
                <Card key={p.id} className="p-3 text-sm">
                  <form action={decideIndexing.bind(null, p.id)} className="flex flex-wrap items-center gap-3">
                    <Link href={`/people/${p.id}`} className="font-medium text-primary hover:underline">{p.name}</Link>
                    <label className="flex items-center gap-1">Birthday <input type="date" name="birthday" defaultValue={p.birthday ? p.birthday.toISOString().slice(0, 10) : ""} className="h-8 rounded-theme border border-border bg-surface text-text [color-scheme:light] px-2" /></label>
                    {!p.birthday && <label className="flex items-center gap-1"><input type="checkbox" name="attest" /> adult, has agreed</label>}
                    {isMinor(p) && <label className="flex items-center gap-1"><input type="checkbox" name="parentInstruction" /> a parent asked</label>}
                    <label className="flex items-center gap-1"><input type="checkbox" name="faceIndexing" /> recognize</label>
                    <Button type="submit" size="sm" variant="secondary">Decide</Button>
                  </form>
                </Card>
              ))}
            </div>
          )}
        </section>

        <section>
          <h2 className="font-display text-xl font-semibold mb-1">Import from Google Photos (Takeout)</h2>
          <TakeoutAdmin
            configured={Boolean(inboxDir())}
            dir={inboxDir()}
            archives={archives.map((a) => ({ ...a, modifiedAt: a.modifiedAt.toISOString() }))}
            imports={takeoutImports.map((i, n) => ({ id: i.id, archiveName: i.archiveName, status: i.status, imported: i.imported, skipped: i.skipped, failed: i.failed, repaired: i.repaired, collectionsCreated: i.collectionsCreated, startedAt: i.startedAt.toISOString(), endedAt: i.endedAt?.toISOString() ?? null, report: (i.report as never) ?? null, ownerName: i.ownerId && i.ownerId !== i.startedById ? memberName(i.ownerId) : null, unreviewed: takeoutUnreviewed[n] }))}
            members={members.filter((m) => !m.removingAt).map((m) => ({ id: m.id, label: m.name || m.email }))}
            meId={me.id}
          />
        </section>

        <section id="notes" className="scroll-mt-4">
          <h2 className="font-display text-xl font-semibold mb-1">Notes from visitors</h2>
          <p className="text-sm text-muted mb-3" data-testid="notes-summary">
            {notesTotal === 0
              ? "Nobody has sent a note yet. Anybody looking at the album can write to the family from the link at the foot of every page."
              : notesUnread === 0
                ? `${notesTotal} note${notesTotal === 1 ? "" : "s"}, all read.`
                : `${notesUnread} new note${notesUnread === 1 ? "" : "s"}${notesUnread < notesTotal ? `, ${notesTotal} in all` : ""}.`}
          </p>
          <Link href="/admin/notes" className="text-primary hover:underline text-sm">Read the notes</Link>
        </section>

        <section id="wrong-trip" className="scroll-mt-4">
          <h2 className="font-display text-xl font-semibold mb-1">Photos that may be on the wrong trip</h2>
          {wrongTrips.length === 0 ? (
            <p className="text-sm text-muted" data-testid="wrong-trip-summary">None. When a day on a trip looks like it is from another trip, it shows here and on that trip&apos;s page.</p>
          ) : (
            <>
              <p className="text-sm text-muted mb-3" data-testid="wrong-trip-summary">
                {wrongTrips.length === 1 ? "1 trip has" : `${wrongTrips.length} trips have`} photos that look like they are from another trip. Open the trip to move them, or to say they belong there.
              </p>
              <ul className="text-sm space-y-1">
                {wrongTrips.map((t) => (
                  <li key={t.slug}>
                    <Link href={`/trips/${t.slug}#wrong-trip`} className="font-medium text-primary hover:underline">{t.title}</Link>
                    {`: ${t.items} photo${t.items === 1 ? "" : "s"}${t.groups > 1 ? ` on ${t.groups} days` : ""}`}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <section>
          <h2 className="font-display text-xl font-semibold mb-1">Trash</h2>
          <p className="text-sm text-muted mb-3">
            {trashed === 0
              ? "Nothing in the trash. Any family member can take an item out of the album and say why; it disappears everywhere at once and waits here for you."
              : `${trashed} item${trashed === 1 ? "" : "s"} taken out of the album by family members, hidden everywhere but still on disk. Restore or delete for good.`}
          </p>
          <Link href="/admin/trash" className="text-primary hover:underline text-sm">Open the trash</Link>
        </section>

        {(!identity.ok || storageFindings?.orphanFolderCount || quarantine.length > 0) && (
          <section className="space-y-3">
            <h2 className="font-display text-xl font-semibold mb-1">Storage</h2>
            {!identity.ok && <StorageIdentityNotice kind={identity.kind} problem={identity.problem} block={!rebindBlock ? null : "unreadable" in rebindBlock ? "unreadable" : { minutesAgo: rebindBlock.minutesAgo, until: utcStamp(rebindBlock.until) }} waitHours={HEARTBEAT_STALE_MS / 3600_000} />}
            <OrphanFoldersAdmin count={identity.ok ? (storageFindings?.orphanFolderCount ?? 0) : 0} sample={storageFindings?.orphanFolderSample ?? []} checkedAt={storageFindings?.orphanFoldersCheckedAt?.toISOString() ?? null} quarantine={quarantine} keepDays={QUARANTINE_KEEP_MS / 86_400_000} />
          </section>
        )}

        <section>
          <DuplicatesPanel rows={duplicateRows} total={dupeGroups.length} />
        </section>

        <section>
          <h2 className="font-display text-xl font-semibold mb-3">Embedded videos no longer available</h2>
          <p className="text-sm text-muted mb-3">Checked weekly against YouTube. A video that was deleted or made private shows here; open it to replace the link or delete the item.</p>
          {unavailable.length === 0 ? (
            <p className="text-sm text-muted">None.</p>
          ) : (
            <Card className="divide-y divide-border">
              {unavailable.map((v) => (
                <div key={v.id} className="flex items-center justify-between gap-3 p-3 text-sm">
                  <div className="min-w-0">
                    <Link href={`/photos/${v.id}`} className="font-medium text-primary hover:underline">{v.title ?? "Untitled video"}</Link>
                    <div className="text-muted truncate">{v.externalUrl} · checked {v.externalCheckedAt?.toLocaleDateString("en-US")}</div>
                  </div>
                </div>
              ))}
            </Card>
          )}
        </section>

        {deleting.length > 0 && (
          <section id="being-deleted">
            <h2 className="font-display text-xl font-semibold mb-3">Trips being deleted</h2>
            <Card className="divide-y divide-border">
              {deleting.map((t) => (
                <div key={t.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
                  <div className="min-w-0">
                    <div className="font-medium">{t.title}</div>
                    <div className="text-muted">
                      {t._count.photos} photo{t._count.photos === 1 ? "" : "s"} still to let go of. It is no longer shown to anyone, and the album finishes it in the background.
                    </div>
                  </div>
                  <form action={finishDeletingTrip.bind(null, t.id)}>
                    <Button type="submit" variant="secondary" size="sm">Finish now</Button>
                  </form>
                </div>
              ))}
            </Card>
          </section>
        )}

        <section>
          <h2 className="font-display text-xl font-semibold mb-3">Members</h2>
          {linkKeyFromDatabase() && process.env.NODE_ENV === "production" && (
            <p className="mb-3 rounded-theme border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="link-key-unset">
              Television and unsubscribe links are signed with a key kept in the database. Set LINK_SIGNING_KEY on the server (see the deployment guide) so a copy of the database cannot be used to open private photos.
            </p>
          )}
          <Card className="divide-y divide-border">
            {members.map((m) => (
              <div key={m.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
                <div className="min-w-0">
                  <div className="font-medium flex items-center gap-2">
                    {m.name ?? m.email}
                    <Badge tone={m.role === "ADMIN" ? "primary" : "neutral"}>{m.role === "ADMIN" ? "Admin" : "Member"}</Badge>
                    {m.id === me.id && <Badge tone="accent">You</Badge>}
                    {m.removingAt && <Badge tone="neutral">Being removed</Badge>}
                  </div>
                  <div className="text-muted truncate">
                    {m.email} · {m._count.photos} photo{m._count.photos === 1 ? "" : "s"} · {m._count.trips} trip{m._count.trips === 1 ? "" : "s"} · weekly email {m.weeklyDigest ? "on" : "off"}
                  </div>
                </div>
                {!m.removingAt && (
                  <form action={setMemberWeeklyEmail.bind(null, m.id, !m.weeklyDigest)}>
                    <Button type="submit" variant="secondary" size="sm" aria-label={`${m.weeklyDigest ? "Turn off" : "Turn on"} the weekly email for ${m.name ?? m.email}`}>
                      {m.weeklyDigest ? "Turn off weekly email" : "Turn on weekly email"}
                    </Button>
                  </form>
                )}
                <form action={setMemberName.bind(null, m.id)} className="flex items-center gap-1">
                  <input name="name" defaultValue={m.name ?? ""} placeholder="Name" aria-label={`Name for ${m.email}`} maxLength={80} className="h-8 w-36 rounded-theme border border-border px-2 text-sm" />
                  <Button type="submit" variant="secondary" size="sm">Save</Button>
                </form>
                {m.id !== me.id && (
                  <div className="flex gap-2">
                    {!m.removingAt && (
                      <form action={setRole.bind(null, m.id, m.role === "ADMIN" ? "MEMBER" : "ADMIN")}>
                        <Button type="submit" variant="secondary" size="sm">{m.role === "ADMIN" ? "Make member" : "Make admin"}</Button>
                      </form>
                    )}
                    {/* A removal interrupted half-way carries on from where it stopped; the worker also finishes it. */}
                    <form action={removeMember.bind(null, m.id)}>
                      <Button type="submit" variant="danger" size="sm">{m.removingAt ? "Finish removing" : "Remove"}</Button>
                    </form>
                  </div>
                )}
                {!m.removingAt && <MemberSignIns userId={m.id} label={m.name || m.email} isMe={m.id === me.id} />}
              </div>
            ))}
          </Card>
        </section>
      </Container>
    </AppShell>
  );
}
