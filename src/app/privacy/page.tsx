import Link from "next/link";
import { env } from "@/lib/env";
import { envFlag } from "@/lib/env-flag";
import { inboxDir } from "@/lib/takeout/inbox";
import { getViewer } from "@/lib/auth/viewer";
import { AppShell, Container } from "@/components/layout/AppShell";
import { Card } from "@/components/ui";
import { annotationGates } from "@/lib/annotation/eligibility";
import { mlConfigured } from "@/lib/ml/client";
import { faceGates } from "@/lib/people/gates";
import { petGates } from "@/lib/pets/gates";
import { faceCounts } from "@/lib/people/queries";
import { originOf, DEFAULT_TILE_ORIGIN, DEFAULT_GLYPH_ORIGIN } from "@/lib/security/csp";
import { CAST_LINK_LONGEST_MS, CAST_LINK_MS } from "@/lib/cast/link";
import { KEEP_DAYS as NOTE_KEEP_DAYS } from "@/lib/notes/notes";
import { DEFAULT_PRIVATE_RADIUS_M, TRACK_END_TRIM_M } from "@/lib/privacy/visitors";

export const metadata = { title: "Privacy", robots: { index: false, follow: false } };

/**
 * How long the safety copy keeps things, as infra/aws/safety-copy/safety-copy.yaml sets them by default
 * (KeepDeletedDays, and DatabaseDumpDays plus KeepDeletedDays for a database dump). Kept here as words for the
 * family; if the stack is deployed with other numbers, change these with it.
 */
const SAFETY_DELETED_DAYS = 180;
const SAFETY_DUMP_DAYS = 90 + 180;
/** How many days the local nightly dumps are kept (docs/DEPLOY.md §9). */
const LOCAL_BACKUP_DAYS = 14;

/**
 * One way something leaves the album: in plain words for the family (`what`, `when`), and the switch for the person
 * who runs it (`operator`), which is shown only in the collapsed section at the foot of the page.
 */
type Flow = { name: string; what: string; when: string; operator: string; enabled: boolean };

/**
 * The album's privacy statement: who can see what, what leaves the server, what is kept and for how long.
 *
 * Anybody may read it, signed in or not: a visitor on a shared link, somebody sending the family a note, and the
 * app stores (which want a privacy statement that opens without signing in). A member is also told which switches
 * are on and how much face data is stored; anybody else reads the same page without those live details.
 *
 * Written for the family first: a short summary at normal size, then the detail, and the operator's switches
 * (environment variables and the like) folded away at the foot. Each change that adds a way for something to leave
 * the album extends `flows` in the same commit.
 */
export default async function PrivacyPage() {
  const viewer = await getViewer();
  const member = viewer.kind === "user";
  const e = env();
  const gates = await annotationGates();
  const fg = await faceGates();
  const fc = member ? await faceCounts(fg.retentionDays) : null;
  const tiered = e.STORAGE_DRIVER === "tiered";
  // The nightly safety copy runs on the server outside the album; the operator says it is on (docs/SAFETY-COPY.md).
  const safetyCopy = envFlag(process.env.SAFETY_COPY_ENABLED);
  const castHours = Math.round(CAST_LINK_MS / 3_600_000);
  const oldAppHours = Math.round(CAST_LINK_LONGEST_MS / 3_600_000);
  // The map provider's host names as this album is set up, the same ones the browser is allowed to reach.
  const hostOf = (origin: string) => origin.replace(/^https?:\/\//, "");
  const mapHosts = [...new Set([originOf(process.env.NEXT_PUBLIC_TILE_URL) ?? DEFAULT_TILE_ORIGIN, originOf(process.env.NEXT_PUBLIC_MAP_STYLE_URL), originOf(process.env.NEXT_PUBLIC_MAP_GLYPHS_URL) ?? DEFAULT_GLYPH_ORIGIN].filter((o): o is string => Boolean(o)).map(hostOf))].join(" and ");
  const onOff = (on: boolean) => (on ? "on" : "off");

  const flows: Flow[] = [
    {
      name: "Map pictures",
      what: `Maps are drawn from pictures your phone or computer fetches straight from the map provider (${mapHosts}). The provider sees which part of the world is being looked at and your internet address. It is never sent a photo, a trip, a route or a shared link. In a photo's details, a visitor sees the little map only after pressing "Show on a map".`,
      when: "Whenever a map is on the screen: the map pages, an outing's page, a photo's details, and the TV during a slideshow.",
      operator: "Point NEXT_PUBLIC_TILE_URL (and NEXT_PUBLIC_MAP_STYLE_URL, NEXT_PUBLIC_MAP_GLYPHS_URL) at a self-hosted tile server to keep this inside.",
      enabled: true,
    },
    {
      name: "The AI helper (Anthropic)",
      what: "To write a description so photos can be found by searching, the album sends Anthropic (the company that makes the Claude helper) a web-sized copy of the photo (a few frames of a clip), with its caption, title and notes, the date, the camera, and the trip and collection names. When a member presses \"Describe\" on an outing, a trip or a collection, it sends up to 8 (outing) or 12 (trip or collection) photos together, with their captions and notes, the title and dates, and for an outing its distance, time and climb. It never sends the original file, face data, heart rate, or the name of anybody who has not agreed to be named (or any child). For a photo with no location it may guess the place, but only public places or the town, never a house or an address.",
      when: "Only while an admin has turned it on. A photo, trip or collection can be kept away from the helper on its own settings.",
      operator: `Needs both ANNOTATION_ENABLED and the admin's opt-in on the Admin page. The helper's raw answers are kept ${e.ANNOTATION_RAW_RETENTION_DAYS} days for checking, then deleted, and are deleted with the item.`,
      enabled: gates.active,
    },
    {
      name: "Showing photos on a TV (Google Cast)",
      what: `When a member casts a slideshow from the phone app, the TV loads Google's casting software, so Google learns that the album is being cast. The TV then fetches each picture from the album with a special address that works for ${castHours === 1 ? "an hour" : `${castHours} hours`} (${oldAppHours} hours from an older version of the app) without signing in, for anybody who has it. Each slide carries its title, place, date and the names of the people in it, and the TV fetches map pictures around each photo's place from the map provider, in order, from your home's internet address.`,
      when: "Only while somebody is casting from the phone app.",
      operator: "Casting uses the receiver page at /cast/receiver (registered with Google under the app's Cast app id) and signed picture addresses (src/lib/cast/link.ts).",
      enabled: true,
    },
    {
      name: "Looking up an address (OpenStreetMap)",
      what: "When a member types an address to set where a photo was taken, only the words they typed go to OpenStreetMap's address service, with the album's web address so that service knows who is asking. Never a photo or anything about it. The album keeps no copy of what was looked up.",
      when: "Only when a member presses Look up. Clicking the map or typing the two numbers of a map pin contacts nobody.",
      operator: "GEOCODER_ENABLED=false turns it off; GEOCODER_URL points it at your own server.",
      enabled: e.GEOCODER_ENABLED,
    },
    {
      name: "Email",
      what: "Sign-in links and invitations, the weekly email of what's new (for members who turn it on), and visitors' notes to the admins. The weekly email names only trips and collections anyone can see, and only shows pictures anyone can see.",
      when: "When somebody signs in or is invited, on Sunday mornings for the weekly email, and when a note is sent.",
      operator: "Sent through SMTP_HOST; with it empty, emails are written to the server's log instead.",
      enabled: Boolean(e.SMTP_HOST),
    },
    {
      name: "YouTube",
      what: "Longer videos live on YouTube as unlisted videos, which anybody with the YouTube link can watch, whatever this album says. When a video is added the server asks YouTube for its title, picture and length; pressing play loads YouTube's player (from youtube-nocookie.com).",
      when: "Adding a video, pressing play, and a weekly check that each video still exists.",
      operator: "The length is asked for only with YOUTUBE_API_KEY set.",
      enabled: true,
    },
    {
      name: "Google Photos",
      what: "A member who connects Google can pick photos to bring in. The album keeps a locked (encrypted) key for that member's Google account and asks Google only for the photos they pick. Google learns that they imported, and when.",
      when: "Only when a member presses Pick from Google Photos. Disconnect deletes the key and asks Google to forget it.",
      operator: `GOOGLE_OAUTH_CLIENT_ID empty hides the button. A Takeout import (IMPORT_INBOX_DIR, ${inboxDir() ? "set" : "not set"}) sends nothing: the files are copied onto the server.`,
      enabled: Boolean(e.GOOGLE_OAUTH_CLIENT_ID),
    },
    {
      name: "Facebook",
      what: "Nothing until somebody presses Share on Facebook. Then Facebook is given the trip's address and reads that page for a preview. For a private link the button first asks, because posting a private link lets anybody who sees the post open it.",
      when: "Only when the button is pressed.",
      operator: "The button appears only on trips and collections that are public or shared by link.",
      enabled: true,
    },
    {
      name: "Amazon (safety copies)",
      what: safetyCopy
        ? `Every night a copy of every photo, clip and scan, and of the album's database (names, email addresses, comments, face data), is sent to Amazon's cloud (S3 Glacier, in another region), locked and encrypted, so nothing is lost if the server is. Nobody can delete these copies early, not even the admin: that is what keeps them safe.`
        : "The person who runs the album can send a nightly safety copy of the photos and the database to Amazon's cloud. It is not switched on here.",
      when: safetyCopy ? "Every night." : "Not at the moment.",
      operator: "deploy/safety-copy.sh run by cron (docs/SAFETY-COPY.md). Set SAFETY_COPY_ENABLED=true in the album's .env when it is set up, so this page says so.",
      enabled: safetyCopy,
    },
    ...(tiered
      ? [
          {
            name: "Amazon (older original files)",
            what: `Original files older than ${e.ORIGINALS_GLACIER_AFTER_DAYS} days are kept in Amazon's cloud (S3) rather than on the album's own disk, encrypted and never public. The album fetches one back when a member downloads it.`,
            when: "Always, for older originals.",
            operator: "STORAGE_DRIVER=tiered (docs/ORIGINALS-ON-S3.md).",
            enabled: true,
          },
        ]
      : []),
  ];

  return (
    <AppShell viewer={viewer}>
      <Container className="py-10 max-w-3xl space-y-10 text-base leading-relaxed">
        <div>
          <h1 className="font-display text-3xl font-semibold">Privacy</h1>
          <p className="text-muted mt-2">Who can see your photos, what leaves the album, what is kept and for how long, and how to ask for something to be removed.</p>
        </div>

        <section className="space-y-3" aria-labelledby="in-short">
          <h2 id="in-short" className="font-display text-2xl font-semibold">In short</h2>
          <ul className="list-disc pl-6 space-y-2">
            <li><strong>Family members</strong> who are signed in see everything in the album.</li>
            <li><strong>Anybody else</strong> sees only trips and collections the family made public, or opened with a private link that was shared with them.</li>
            <li><strong>People outside the family never see</strong> comments, who added a photo, heart rate or other health figures, the first and last {TRACK_END_TRIM_M} metres of any walk or ride, or anything inside an area an admin has hidden (such as the streets around home).</li>
            <li><strong>Photos are kept</strong> on the album&apos;s own server{safetyCopy ? ", with a locked nightly safety copy in Amazon's cloud" : ""}{tiered ? ", and older original files in Amazon's cloud" : ""}.</li>
            <li><strong>To have something removed</strong>, put it in the trash or ask an admin. On <Link href="/account" className="text-primary underline underline-offset-2">Your account</Link> you can download everything you added, or ask to leave the album.</li>
          </ul>
        </section>

        <section className="space-y-3" aria-labelledby="who-sees">
          <h2 id="who-sees" className="font-display text-2xl font-semibold">Who can see what</h2>
          <p>Every signed-in family member sees everything. Visitors see only trips and collections marked public. A private link opens exactly one trip, collection or outing for whoever has the link, and nothing else of the album.</p>
          <p>A photo can be seen by anybody who can open its trip, or any collection it is in. Putting a photo from a family-only trip into a public collection makes that photo public; the album warns you first.</p>
          <p>What people outside the family are not shown, on public trips and private links alike:</p>
          <ul className="list-disc pl-6 space-y-1">
            <li>comments, and who added each photo;</li>
            <li>heart rate, cadence, power and calories, as figures or as charts;</li>
            <li>the first and last {TRACK_END_TRIM_M} metres of every recorded route, so a walk from the front door does not show the door;</li>
            <li>any part of a route, and where any photo was taken, inside an area an admin has hidden (usually {DEFAULT_PRIVATE_RADIUS_M} metres around home);</li>
            <li>the original files, which can hold where and when a photo was taken. Visitors are given a copy with that information removed.</li>
          </ul>
          <p>Private links are kept out of search engines. Anybody a link is forwarded to can still open it, so if a link has gone further than you meant, make a new link on the trip&apos;s settings (the old one stops working) or make the trip family-only.</p>
          <p>Any family member can download a whole trip or collection as a zip of the original files. Visitors cannot.</p>
        </section>

        <section className="space-y-3" aria-labelledby="leaves">
          <h2 id="leaves" className="font-display text-2xl font-semibold">What leaves the album</h2>
          {flows.map((f) => (
            <Card key={f.name} className="p-4 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <h3 className="font-semibold">{f.name}</h3>
                {member && <span className={`text-sm rounded-full px-2 py-0.5 ${f.enabled ? "bg-emerald-100 text-emerald-800" : "bg-surface-alt text-muted"}`}>{f.enabled ? "Switched on" : "Switched off"}</span>}
              </div>
              <p>{f.what}</p>
              <p><span className="font-medium">When:</span> {f.when}</p>
            </Card>
          ))}
        </section>

        <section className="space-y-3" aria-labelledby="kept">
          <h2 id="kept" className="font-display text-2xl font-semibold">What is kept, and for how long</h2>
          <p><strong>Photos and videos</strong> are kept as they were added, with smaller copies for the web. Crops and colour changes never change the file you added. Something put in the trash disappears from the album at once and is kept until an admin deletes it for good.</p>
          <p><strong>Deleted for good</strong> means gone from the album straight away. {safetyCopy ? `It stays in the locked safety copy for up to ${SAFETY_DELETED_DAYS} days, and in the database copies there for up to ${SAFETY_DUMP_DAYS} days, which nobody can shorten. ` : ""}The server&apos;s own nightly backups keep it for up to {LOCAL_BACKUP_DAYS} days.</p>
          <p><strong>Visit counts.</strong> {member ? `Counting is ${onOff(e.VISITOR_STATS_ENABLED)}. ` : ""}When a page is opened the album writes down which kind of page it was and which trip, collection or photo, whether it was a family member, a private link or a public visitor, and which website linked here. It does not keep internet addresses or the full address of the page, and it does not record which pages a particular family member opened: for each member it only counts how many pages they opened each day, which admins can see. Everything is deleted after {e.VISITOR_STATS_RETENTION_DAYS} days.</p>
          <p><strong>Notes to the family.</strong> A note sent from the &ldquo;Send the family a note&rdquo; page, with the name and email address given, is emailed to the admins and kept for {NOTE_KEEP_DAYS} days, then deleted. Only admins can read it.</p>
          <p><strong>Signing in.</strong> A sign-in on the website lasts about three months. A phone stays signed in until it is signed out, which you can do on Your account. Sign-in links in emails work once, for fifteen minutes.</p>
        </section>

        <section className="space-y-3" aria-labelledby="faces">
          <h2 id="faces" className="font-display text-2xl font-semibold">Faces and pets</h2>
          <p>Face recognition is {member ? `${onOff(fg.active)}` : "switched on or off by the admins"}. It happens on the album&apos;s own server and nothing about faces is sent anywhere.</p>
          <p>When it is on, the album makes a face template (a set of numbers describing a face) for every face in every new photo. A template nobody has named is deleted after {fg.retentionDays} days.</p>
          <p>Recognising a named person is a separate choice an admin makes for each person, off to start with, and never for a child without a parent asking. Even then, a match is only a suggestion until a family member confirms it.</p>
          <p>A person can be <strong>forgotten</strong> at any time, by an admin or by the family member who added them. That deletes their face templates, means they are never recognised or suggested again, and takes their name out of everything the AI helper wrote and out of search. New photos of them still get an unnamed template like any stranger&apos;s, which can never be named as them and is deleted after {fg.retentionDays} days. The only way to make no templates at all is for an admin to turn face recognition off for the whole album. {safetyCopy ? `Copies of the database in the safety copy keep the old templates until they expire, up to ${SAFETY_DUMP_DAYS} days.` : ""}</p>
          <p>Members can also tag who is in a photo by pointing at them. That writes down who is where and nothing else.</p>
          <p>Pets are spotted the same way, on this server only{member ? ` (${onOff(petGates().active)})` : ""}, and only ever suggested until a member confirms.</p>
          {member && fc && <p className="text-muted">Stored now: {fc.templates} face templates, {fc.unnamed} of them unnamed{fc.nextPurge ? `; the oldest unnamed one is deleted by ${fc.nextPurge.toLocaleDateString("en-US")}` : ""}.</p>}
        </section>

        <section className="space-y-3" aria-labelledby="app">
          <h2 id="app" className="font-display text-2xl font-semibold">The phone app</h2>
          <p><strong>Adding photos by itself</strong> is off unless you turn it on. When on, only photos and videos taken with that phone&apos;s camera are added: never screenshots, downloads or pictures saved from messages.</p>
          <p><strong>Recording a route</strong> uses the phone&apos;s location only while you are recording. The route stays on the phone until you add it to a trip.</p>
          <p><strong>Garmin.</strong> Your Garmin key stays on your phone. The app fetches your activities from Garmin itself and sends the album only the routes you choose. Heart rate, cadence and power are taken out first unless you turn on &ldquo;Send heart rate, cadence and power&rdquo;; even then, only family members see them.</p>
          <p><strong>Casting to a TV</strong>: see &ldquo;Showing photos on a TV&rdquo; above.</p>
        </section>

        <section className="space-y-3" aria-labelledby="yours">
          <h2 id="yours" className="font-display text-2xl font-semibold">Your things, and leaving</h2>
          <p>On <Link href="/account" className="text-primary underline underline-offset-2">Your account</Link> you can download a zip of everything you added (the original files, and a list of your trips, routes and comments).</p>
          <p>You can also ask to be removed from the album. You choose what happens to the photos and routes you added: <strong>kept in the album</strong> for the family (they are then shown under an admin&apos;s name), or <strong>removed</strong>. Your comments stay, marked &ldquo;a former member&rdquo;. An admin carries out the request. Anything removed stays in backups for the times given above, then is gone.</p>
          <p>Anybody, family or not, can ask for a photo of themselves to be taken down: <Link href="/note" className="text-primary underline underline-offset-2">send the family a note</Link>.</p>
        </section>

        <details className="rounded-theme border border-border p-4">
          <summary className="cursor-pointer font-semibold min-h-12 flex items-center">For the technically minded (the person who runs the album)</summary>
          <div className="mt-3 space-y-3 text-sm">
            <ul className="list-disc pl-5 space-y-2">
              {flows.map((f) => (
                <li key={f.name}><span className="font-medium">{f.name}{member ? ` (${onOff(f.enabled)})` : ""}:</span> {f.operator}</li>
              ))}
            </ul>
            <p>Faces: FACE_INDEXING_ENABLED{member ? ` (${onOff(fg.envEnabled)})` : ""} and the admin&apos;s opt-in on the Admin page; templates are made by the ML sidecar{member ? ` (${mlConfigured() ? "configured" : "not configured"})` : ""}, which runs on the same machine with no outside network access and writes nothing to disk or logs. Unnamed templates are purged after FACE_UNNAMED_RETENTION_DAYS ({fg.retentionDays}).</p>
            <p>Visit counts: VISITOR_STATS_ENABLED and VISITOR_STATS_RETENTION_DAYS ({e.VISITOR_STATS_RETENTION_DAYS}). Each visit row holds a sha256 of the day&apos;s random salt, the caller&apos;s address and the browser&apos;s user agent; the salt is deleted with the day, so the hash cannot be turned back into an address or followed into the next day. A member&apos;s visits are counted per day in MemberVisitDay, apart from the visit rows, which carry no member id.</p>
            <p>Where things are: originals and renditions under the media volume; the database in PostgreSQL on the same machine; local nightly dumps kept {LOCAL_BACKUP_DAYS} days (docs/DEPLOY.md §9){safetyCopy ? `; the safety copy in S3 Glacier Deep Archive under Object Lock: versions locked 90 days, deleted files kept ${SAFETY_DELETED_DAYS} days, database dumps ${SAFETY_DUMP_DAYS} days in all` : ""}{tiered ? `; originals older than ORIGINALS_GLACIER_AFTER_DAYS (${e.ORIGINALS_GLACIER_AFTER_DAYS}) in the ORIGINALS_S3_BUCKET` : ""}. Removing a member hands what they added to the acting admin, or deletes it, as the member asked; their visit counts and sessions go with them.</p>
            <p>Visitors: private places (Admin page) and the {TRACK_END_TRIM_M} m route-end trim are applied on the server to every track point, line, photo pin, photo detail and grid sent to anybody not signed in, and to a member viewing a share page as its visitors do (src/lib/privacy). Share pages are sent X-Robots-Tag: noindex and Referrer-Policy: no-referrer. Public media may be cached by browsers for an hour and shared caches for five minutes.</p>
          </div>
        </details>
      </Container>
    </AppShell>
  );
}
