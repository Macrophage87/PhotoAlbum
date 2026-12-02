import { expect, test, type Dialog, type Locator, type Page } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import sharp from "sharp";
import { stillIsBlank } from "@/lib/images/poster";
import { createTrip, expectOneSetOfMetadata, inviteFor, magicLinkFor, pressSignIn, resetDb, setVisibility, signIn, withDb } from "./helpers";

// Must match ADMIN_EMAIL as set by scripts/e2e-server.mjs: only that address may bootstrap the admin account.
const ADMIN = process.env.E2E_ADMIN_EMAIL ?? "e2e-admin@example.com";
// What the album calls the admin, who has no display name here: the part of the address before the @ (uploaderLabel).
const ADMIN_LABEL = ADMIN.split("@")[0];
const fixture = (n: string) => path.join(__dirname, "../fixtures", n);

/**
 * A photograph the album has never seen: the fixture with one pixel nudged at random, its date, place and the rest of
 * its metadata kept. These tests send the same handful of fixtures over and over while meaning a different photograph
 * each time, and the album folds an upload whose pixels match one it already has into that one, from whoever it comes
 * (src/lib/media/same-photo.ts): a few bytes after the JPEG's end marker no longer make another photograph of it. One
 * pixel does, and changes nothing anything else here looks at (the mock ML sidecar sees the same picture in it).
 */
async function newPicture(name: string): Promise<Buffer> {
  // Four 8x8 blocks of their own colours in the corner. One changed pixel is not enough: JPEG rounds a single pixel
  // close to its neighbours away often enough (about 1 picture in 200) that two "new" pictures come out the same,
  // and the album then rightly treats the second as the first.
  const strip = Buffer.alloc(32 * 8 * 3);
  for (let block = 0; block < 4; block++) {
    const colour = [Math.floor(Math.random() * 256), Math.floor(Math.random() * 256), Math.floor(Math.random() * 256)];
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) strip.set(colour, (y * 32 + block * 8 + x) * 3);
  }
  return sharp(fixture(name))
    .composite([{ input: strip, raw: { width: 32, height: 8, channels: 3 }, left: 0, top: 0 }])
    .keepMetadata()
    .jpeg({ quality: 95 })
    .toBuffer();
}

/**
 * Pick a file only once the page has hydrated, otherwise React's change handler is not attached yet and nothing
 * uploads. The photo uploader offers two ways in — the phone's own storage first, then the photo library — so take
 * the first input rather than insisting there is only one. The track importer's page has just the one.
 *
 * Each JPEG pick is a new photograph (`newPicture`). Tests about duplicates send the same bytes deliberately — see
 * `chooseSameFile`.
 */
async function chooseFile(page: Page, name: string) {
  await page.waitForLoadState("networkidle");
  const input = page.locator('input[type="file"]').first();
  if (/\.jpe?g$/i.test(name)) {
    await input.setInputFiles({ name, mimeType: "image/jpeg", buffer: await newPicture(name) });
    return;
  }
  await input.setInputFiles(fixture(name));
}

/** The very same bytes every time, for the tests that are about the album noticing exactly that. */
async function chooseSameFile(page: Page, name: string, buffer: Buffer) {
  await page.waitForLoadState("networkidle");
  await page.locator('input[type="file"]').first().setInputFiles({ name, mimeType: "image/jpeg", buffer });
}

test.describe.configure({ mode: "serial" });


/** Server-action buttons on a freshly reloaded page can lose a click before hydration; click until the database agrees. */
async function clickUntil(page: Page, button: () => Locator, done: () => Promise<boolean>) {
  await expect
    .poll(async () => {
      if (await done()) return true;
      await page.reload();
      await page.waitForLoadState("networkidle");
      const b = button();
      if (await b.count()) await b.first().click({ timeout: 5_000 }).catch(() => {});
      await page.waitForTimeout(800);
      return done();
    }, { timeout: 40_000, intervals: [1500] })
    .toBe(true);
}

test.beforeAll(async () => {
  await resetDb();
});

test("first sign-in bootstraps the admin and lands on the trip grid", async ({ context, page }) => {
  await signIn(context, ADMIN);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Trips" })).toBeVisible();
  // Admin is one of the links folded behind "More" at a laptop's width.
  await page.getByTestId("nav-more").click();
  await expect(page.getByRole("link", { name: "Admin", exact: true })).toBeVisible();
  const role = await withDb((c) => c.query('SELECT role FROM "User" WHERE email = $1', [ADMIN]));
  expect(role.rows[0].role).toBe("ADMIN");
});

test("a used or bad sign-in link is rejected", async ({ page }) => {
  await page.goto("/auth/verify?token=not-a-real-token");
  await expect(page).toHaveURL(/\/auth\/signin\?error=invalid/);
  await expect(page.getByText("isn't valid")).toBeVisible();
});

test("opening a sign-in link does not use it up; only its Sign in button does", async ({ page }) => {
  // A mail scanner fetching the link first must leave it working for the person.
  const link = await magicLinkFor(ADMIN);
  await page.goto(link);
  await page.goto(link);
  await expect(page.getByText("Signing in as e•••@example.com")).toBeVisible();
  await pressSignIn(page);
  await page.waitForURL("**/");
  // Signed out again, since the sign-in page sends a member straight on.
  await page.context().clearCookies();
  await page.goto(link);
  await expect(page).toHaveURL(/\/auth\/signin\?error=used/);
});

test("the code from the invitation email signs in on the invitation page itself", async ({ browser }) => {
  // An invitation whose link this test holds, as the email would carry it.
  const email = "e2e-invited-code@example.com";
  const token = randomBytes(32).toString("base64url");
  await withDb((c) =>
    c.query(
      `INSERT INTO "Invite" (id, email, "tokenHash", role, "invitedById", "expiresAt") SELECT $1, $2, $3, 'MEMBER', id, now() + interval '14 days' FROM "User" WHERE email = $4`,
      [randomBytes(12).toString("hex"), email, createHash("sha256").update(token).digest("hex"), ADMIN],
    ),
  );
  const fresh = await browser.newContext();
  const page = await fresh.newPage();
  await page.goto(`/invite/${token}`);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  // The email's code is only kept as a hash, salted with this browser's request id: give the link a code this test
  // knows, worked out the way the album does (src/lib/auth/sign-in-code.ts).
  const requestId = (await fresh.cookies()).find((c) => c.name === "signin_request")?.value;
  expect(requestId).toBeTruthy();
  const code = "246810";
  await expect
    .poll(async () => (await withDb((c) => c.query(`UPDATE "MagicLinkToken" SET "codeHash" = $2 WHERE email = $1 AND "usedAt" IS NULL AND "codeHash" IS NOT NULL`, [email, createHash("sha256").update(`${requestId}:${code}`).digest("hex")]))).rowCount)
    .toBe(1);
  // Typed on the invitation page, where the form posts to /invite/<token>, not to /auth.
  await page.getByLabel("Type the code from the email").fill("246 810");
  await page.getByRole("button", { name: "Sign in with the code" }).click();
  await page.waitForURL((u) => u.pathname === "/", { timeout: 20_000 });
  const made = await withDb((c) => c.query(`SELECT role FROM "User" WHERE email = $1`, [email]));
  expect(made.rows[0]).toMatchObject({ role: "MEMBER" });
  await fresh.close();
  // Nobody else in this file expects another member.
  await withDb(async (c) => {
    await c.query(`DELETE FROM "User" WHERE email = $1`, [email]);
    await c.query(`DELETE FROM "Invite" WHERE email = $1`, [email]);
  });
});

test("uploading a photo processes it and assigns it to the trip by date", async ({ context, page }) => {
  await signIn(context, ADMIN);
  await createTrip({ slug: "acadia", title: "Acadia", start: "2025-08-10", end: "2025-08-16", ownerEmail: ADMIN });
  await page.goto("/upload");
  await chooseFile(page, "photo-with-gps.jpg");
  await expect(page.locator("img[src*='/api/photos/']")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("upload-progress")).toHaveText("All 1 uploaded.");
  await page.goto("/trips/acadia/photos");
  await expect(page.getByRole("heading", { name: /1 photo/ })).toBeVisible();
  const row = await withDb((c) => c.query('SELECT id, status, "takenAtSource", lat FROM "Photo" LIMIT 1'));
  expect(row.rows[0]).toMatchObject({ status: "READY", takenAtSource: "EXIF_OFFSET" });
  // A place can be set by hand: look a spot up, take the hit, save; the position is marked as set by a member.
  await page.goto(`/photos/${row.rows[0].id}`);
  await page.waitForLoadState("networkidle");
  const place = page.getByTestId("place-editor");
  await place.getByRole("button", { name: /Change place|Set a place/ }).click();
  await place.getByLabel("Look up a place").fill("Jordan Pond");
  await place.getByRole("button", { name: "Look up" }).click();
  await place.getByRole("button", { name: /Jordan Pond, Mount Desert Island/ }).click();
  await place.getByRole("button", { name: "Save place" }).click();
  // The label names whoever pinned it, falling back to the part of their address before the @.
  await expect(place.getByText(`set by ${ADMIN_LABEL}`)).toBeVisible();
  // What was looked up is what the place is called: the coordinates are shown under the name, not instead of it.
  await expect(place.getByTestId("place-name")).toHaveText(/Jordan Pond/);
  await expect(place.getByText("44.32600, -68.25300")).toBeVisible();
  const placed = await withDb((c) => c.query('SELECT lat, lng, "gpsSource", "placeName" FROM "Photo" WHERE id = $1', [row.rows[0].id]));
  expect(placed.rows[0]).toMatchObject({ lat: 44.326, lng: -68.253, gpsSource: "MANUAL" });
  expect(placed.rows[0].placeName).toMatch(/Jordan Pond/);
  expect(Number(row.rows[0].lat)).toBeCloseTo(44.35, 3);
});

test("the pickers search rather than listing every trip and collection", async ({ browser, context, page }) => {
  await signIn(context, ADMIN);
  // The lookup answers a shortlist, by name, and only for members.
  const all = await page.request.get("/api/containers?kind=trip");
  expect(all.ok()).toBe(true);
  const { hits } = (await all.json()) as { hits: { title: string; slug: string }[] };
  expect(hits.length).toBeGreaterThan(0);
  expect(hits.length).toBeLessThanOrEqual(20);
  const narrowed = await page.request.get("/api/containers?kind=trip&q=acad");
  expect(((await narrowed.json()) as { hits: { slug: string }[] }).hits.map((h) => h.slug)).toEqual(["acadia"]);
  const nothing = await page.request.get("/api/containers?kind=trip&q=zzzznotatrip");
  expect(((await nothing.json()) as { hits: unknown[] }).hits).toHaveLength(0);

  const anon = await browser.newContext();
  const anonPage = await anon.newPage();
  expect((await anonPage.request.get("/api/containers?kind=trip")).status()).toBe(401);
  await anon.close();

  // The front page finds a trip by name rather than asking anyone to scroll for it.
  await page.goto("/");
  await page.getByLabel("Find a trip or collection by its name").fill("Acadia");
  await page.getByRole("button", { name: "Find" }).click();
  await expect(page.getByRole("link", { name: /Acadia/ }).first()).toBeVisible();
  await expect(page.getByText(/1 trip matching/)).toBeVisible();
  await expect(page.getByRole("link", { name: /Yosemite/ })).toHaveCount(0);
});

test("the map across everything shows a photo that is on no trip", async ({ context, page }) => {
  await signIn(context, ADMIN);
  // A placed photo filed under no trip: it used to be missing from the map across everything, while a trip's own map
  // and a collection's map both showed their photos perfectly well.
  const loose = await withDb((c) => c.query(
    `INSERT INTO "Photo" (id, "uploaderId", "originalName", "mimeType", "storageKey", "originalPath", "sizeBytes", status, lat, lng, "gpsSource", "updatedAt", "createdAt")
     SELECT 'e2eloosephoto', id, 'loose.jpg', 'image/jpeg', 'k', 'k/o.jpg', 1, 'READY', 41.9022, 12.4568, 'MANUAL', now(), now() FROM "User" WHERE email = $1 RETURNING id`,
    [ADMIN],
  ));
  expect(loose.rows).toHaveLength(1);
  const payload = await page.request.get("/api/map/geojson");
  expect(payload.ok()).toBe(true);
  const body = await payload.json();
  // A pin is sent as [id, lng, lat, day, …ring slots]; what it is comes when it is clicked.
  expect(body.photos.points.map((p: [string]) => p[0])).toContain("e2eloosephoto");
  const clicked = await (await page.request.get("/api/map/photos?ids=e2eloosephoto")).json();
  expect(clicked.photos).toEqual([expect.objectContaining({ id: "e2eloosephoto", trip: null, uploadedBy: expect.any(String) })]);
  await withDb((c) => c.query(`DELETE FROM "Photo" WHERE id = 'e2eloosephoto'`));
});

test("importing a GPX file creates an activity with stats and a track on the map", async ({ context, page }) => {
  await signIn(context, ADMIN);
  await page.goto("/trips/acadia/import");
  await chooseFile(page, "sample-hr.gpx");
  await expect(page.getByRole("link", { name: "Ocean Path loop" })).toBeVisible({ timeout: 60_000 });
  // The same file again says so rather than adding the ride twice.
  await page.goto("/trips/acadia/import");
  await chooseFile(page, "sample-hr.gpx");
  await expect(page.getByText(/Ocean Path loop: already on this trip/)).toBeVisible({ timeout: 60_000 });
  const act = await withDb((c) => c.query(`SELECT a.id FROM "Activity" a JOIN "Trip" t ON t.id = a."tripId" WHERE t.slug = 'acadia' AND a.title = 'Ocean Path loop'`));
  expect(act.rows).toHaveLength(1);
  await page.goto(`/trips/acadia/activities/${act.rows[0].id}`);
  await expect(page.getByText("Distance")).toBeVisible();
  await expect(page.getByText("Avg heart rate")).toBeVisible();
  await expect(page.getByText(/136 bpm/)).toBeVisible();
});

test("private trips are hidden from anonymous visitors", async ({ browser }) => {
  const anon = await browser.newContext();
  const page = await anon.newPage();
  await page.goto("/trips/acadia");
  await expect(page).toHaveURL(/\/auth\/signin/);
  await page.goto("/");
  await expect(page.getByText("Nothing public yet")).toBeVisible();
  await anon.close();
});

test("a share link opens the trip read-only, and stops working when rotated", async ({ browser }) => {
  await setVisibility("acadia", "LINK", "e2e-share-token");
  const anon = await browser.newContext();
  const page = await anon.newPage();
  await page.goto("/share/e2e-share-token/photos");
  await expect(page.getByText("Shared with you")).toBeVisible();
  await expectOneSetOfMetadata(page);
  const img = page.locator("img[src*='/api/photos/']").first();
  await expect(img).toBeVisible();
  await expect.poll(async () => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByRole("link", { name: "Settings" })).toHaveCount(0);
  // Sharing starts with the link itself, ready to copy; Facebook is beside it rather than instead of it.
  await page.getByTestId("share-open").click();
  await expect(page.getByTestId("copy-link").getByRole("textbox")).toHaveValue(/\/share\/e2e-share-token/);
  await expect(page.getByTestId("share-facebook")).toHaveAttribute("href", /%2Fshare%2Fe2e-share-token/);
  // Link previews fetch the cover without a cookie, so the og:image URL must work on its own.
  //
  // Read from the HTML the server sends rather than from the page's own head. A crawler never runs the page, so
  // that HTML is the thing under test; the head briefly holds two copies of each tag while React hydrates, which
  // is invisible to a preview but enough to make a strict locator throw on a slow machine.
  const served = await page.request.get("/share/e2e-share-token/photos");
  const html = await served.text();
  const ogImages = [...html.matchAll(/<meta property="og:image" content="([^"]*)"/g)].map((m) => m[1]);
  expect(ogImages).toHaveLength(1);
  const ogImage = ogImages[0]!.replace(/&amp;/g, "&");
  expect(ogImage).toContain("share=e2e-share-token");
  const crawler = await browser.newContext();
  const bare = await crawler.request.get(ogImage!);
  expect(bare.ok()).toBe(true);
  // And it arrives as JPEG. Everything the album stores is WebP, which Facebook, Messenger and WhatsApp draw as
  // nothing at all — a card with no picture, which is what the family reads as the link being broken.
  expect(ogImage).toContain("/preview?");
  expect(bare.headers()["content-type"]).toBe("image/jpeg");
  await crawler.close();
  await setVisibility("acadia", "LINK", "rotated-token");
  await page.goto("/share/e2e-share-token");
  await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
  await anon.close();
});

test("public trips are browsable anonymously without edit controls", async ({ browser }) => {
  await setVisibility("acadia", "PUBLIC");
  // Copying needs the clipboard, and a browser hands that over only to a page it has given permission and that is
  // in front. Neither is the album's business — it falls back to selecting the text — but the test is about the
  // copy actually happening, so it asks for the conditions the copy needs.
  const anon = await browser.newContext({ permissions: ["clipboard-write"] });
  const page = await anon.newPage();
  await page.goto("/");
  await expect(page.getByRole("link", { name: /Acadia/ })).toBeVisible();
  await page.goto("/trips/acadia");
  await expect(page.getByRole("heading", { name: "Acadia" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Family sign in" })).toBeVisible();
  await page.getByTestId("share-open").click();
  const shareField = page.getByTestId("copy-link").getByRole("textbox");
  await expect(shareField).toHaveValue(/\/trips\/acadia$/);
  await page.bringToFront();
  await page.getByTestId("copy-link-button").click();
  await expect(page.getByTestId("copy-link-button")).toHaveText("Copied");
  await expect(page.getByTestId("share-facebook")).toHaveAttribute("href", /facebook\.com\/sharer\/sharer\.php\?u=.*%2Ftrips%2Facadia/);
  // What a link brings with it: the title, a line about the trip, and a cover big enough to be drawn large.
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", "Acadia");
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute("content", /\/api\/photos\//);
  await expect(page.locator('meta[property="og:image:width"]')).toHaveAttribute("content", /\d+/);
  await expect(page.locator('meta[property="og:image:height"]')).toHaveAttribute("content", /\d+/);
  await expect(page.locator('meta[property="og:description"]')).toHaveAttribute("content", /\w/);
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute("content", "summary_large_image");
  await expect(page.getByRole("link", { name: "Settings" })).toHaveCount(0);
  // A second click opens the photograph full size, as it does for the family: a copy made for visitors, with none
  // of the file's EXIF (its GPS included) or its name on it.
  const still = await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = 'acadia' AND p."originalName" = 'photo-with-gps.jpg' AND p.status = 'READY' AND p."trashedAt" IS NULL LIMIT 1`));
  await page.goto("/trips/acadia/photos");
  await page.locator(`button:has(img[src*='/api/photos/${still.rows[0].id}/'])`).first().click();
  const full = page.getByRole("dialog", { name: "Photo viewer" }).locator(`a[href*='/api/photos/${still.rows[0].id}/edited']`);
  await expect(full).toBeVisible();
  const copy = await page.request.get((await full.getAttribute("href"))!);
  expect(copy.ok()).toBe(true);
  expect(copy.headers()["content-type"]).toMatch(/^image\/(webp|jpeg)/);
  expect(copy.headers()["content-disposition"]).toBeUndefined();
  const copied = await copy.body();
  for (const marker of ["Exif", "EXIF", "photo-with-gps"]) expect(copied.includes(marker)).toBe(false);
  await page.keyboard.press("Escape");
  await page.goto("/trips/acadia/settings");
  await expect(page).toHaveURL(/\/auth\/signin/);
  await setVisibility("acadia", "PRIVATE");
  await page.goto("/trips/acadia");
  await expect(page).toHaveURL(/\/auth\/signin/);
  await anon.close();
});

test("a visitor sends the family a note about a photo, and an admin reads it on the Admin page", async ({ browser, context, page }) => {
  await setVisibility("acadia", "PUBLIC");
  const still = await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = 'acadia' AND p.status = 'READY' AND p."trashedAt" IS NULL ORDER BY p."createdAt" LIMIT 1`));
  const photoId: string = still.rows[0].id;
  const anon = await browser.newContext();
  const visitor = await anon.newPage();
  await visitor.goto("/trips/acadia/photos");
  // Every page a visitor sees ends with a way to write to the family.
  await expect(visitor.getByTestId("footer-note")).toHaveText("Send the family a note");
  // Also at the top of the page, where a visitor scrolling a long gallery can find it.
  await expect(visitor.getByTestId("nav-note").filter({ visible: true })).toHaveAttribute("href", "/note");
  await visitor.locator(`button:has(img[src*='/api/photos/${photoId}/'])`).first().click();
  await visitor.getByRole("dialog", { name: "Photo viewer" }).getByRole("link", { name: "Send a note about this photo" }).click();
  await expect(visitor).toHaveURL(new RegExp(`/note\\?photo=${photoId}$`));
  await expect(visitor.getByRole("heading", { name: "Send the family a note" })).toBeVisible();
  await expect(visitor.getByTestId("note-photo")).toBeVisible();
  await expect(visitor.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await visitor.waitForLoadState("networkidle");
  await visitor.getByLabel("Your name").fill("Aunt Ruth");
  await visitor.getByLabel(/Your email/).fill("ruth@inbox.family");
  await visitor.getByLabel("Your message").fill("Mom's pictures of Acadia are wonderful!");
  // A form sent within three seconds of being drawn is taken for a script's, so wait as a person would have.
  await visitor.waitForTimeout(3_500);
  await visitor.getByRole("button", { name: "Send note" }).click();
  await expect(visitor.getByText("Sent — thank you!")).toBeVisible();
  // Nothing a visitor is shown says who the admins are.
  expect(await visitor.content()).not.toContain(ADMIN);
  const stored = await withDb((c) => c.query('SELECT name, email, "photoId", "pageUrl", "readAt" FROM "VisitorNote"'));
  expect(stored.rows).toEqual([{ name: "Aunt Ruth", email: "ruth@inbox.family", photoId, pageUrl: "/trips/acadia/photos", readAt: null }]);
  await anon.close();

  await signIn(context, ADMIN);
  await page.goto("/admin");
  await expect(page.getByTestId("notes-summary")).toHaveText("1 new note.");
  await page.getByRole("link", { name: "Read the notes" }).click();
  await expect(page).toHaveURL(/\/admin\/notes$/);
  const note = page.getByTestId("visitor-note");
  await expect(note).toHaveCount(1);
  await expect(note).toContainText("Aunt Ruth");
  await expect(note).toContainText("Mom's pictures of Acadia are wonderful!");
  await expect(note.getByRole("link", { name: "ruth@inbox.family" })).toHaveAttribute("href", "mailto:ruth@inbox.family");
  await expect(note.locator(`a[href="/photos/${photoId}"] img`)).toBeVisible();
  await expect(note.getByText("New", { exact: true })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await note.getByRole("button", { name: "Mark read" }).click();
  await expect(note.getByText("New", { exact: true })).toHaveCount(0);
  await expect(note.getByRole("button", { name: "Mark read" })).toHaveCount(0);
  const read = await withDb((c) => c.query('SELECT "readAt" FROM "VisitorNote"'));
  expect(read.rows[0].readAt).not.toBeNull();
  await page.goto("/admin");
  await expect(page.getByTestId("notes-summary")).toHaveText("1 note, all read.");
  await setVisibility("acadia", "PRIVATE");
});

test("one activity can be sent on its own link, which opens it and nothing else of the trip", async ({ browser, context, page }) => {
  await setVisibility("acadia", "PRIVATE");
  await signIn(context, ADMIN);
  const act = await withDb((c) => c.query(`SELECT id, title FROM "Activity" WHERE title = 'Ocean Path loop' LIMIT 1`));
  const activityId = act.rows[0].id as string;
  // Put a photograph on the walk, since the point of the link is that its own photographs come with it. Nothing
  // else in the suite has filed one here yet, and it is taken off again below so the trip is left as it was found.
  const mine = await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = 'acadia' AND p.status = 'READY' AND p."trashedAt" IS NULL AND p."activityId" IS NULL ORDER BY p.id LIMIT 1`));
  const photoId = mine.rows[0].id as string;
  await withDb((c) => c.query(`UPDATE "Photo" SET "activityId" = $2 WHERE id = $1`, [photoId, activityId]));

  // Make the link from the activity's own page.
  await page.goto(`/trips/acadia/activities/${activityId}`);
  await page.getByTestId("activity-share-on").click();
  await expect(page.getByTestId("activity-shared")).toBeVisible();
  await page.getByTestId("share-open").click();
  const link = await page.getByTestId("copy-link").getByRole("textbox").inputValue();
  expect(link).toMatch(/\/share\/a\/[A-Za-z0-9_-]+$/);
  const token = link.split("/share/a/")[1];

  // A stranger with the link sees the walk, its photographs and its stats.
  const anon = await browser.newContext();
  const guest = await anon.newPage();
  await guest.goto(`/share/a/${token}`);
  await expect(guest.getByText("Shared with you")).toBeVisible();
  await expectOneSetOfMetadata(guest);
  await expect(guest.getByRole("heading", { name: "Ocean Path loop" })).toBeVisible();
  const img = guest.locator("img[src*='/api/photos/']").first();
  await expect(img).toBeVisible();
  await expect.poll(async () => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);

  // Its map and charts load from the activity alone, though the trip is private; the trip's own map stays shut.
  const trackId = (await withDb((c) => c.query(`SELECT "trackId" FROM "Activity" WHERE id = $1`, [activityId]))).rows[0].trackId as string;
  const map = await guest.request.get(`/api/activities/${activityId}/geojson`);
  expect(map.status()).toBe(200);
  const payload = await map.json();
  expect(payload.tracks.features.map((f: { properties: { trackId: string } }) => f.properties.trackId)).toEqual([trackId]);
  for (const f of [...payload.tracks.features, ...payload.photos.features]) expect(f.properties).toMatchObject({ activityId, tripSlug: "", tripTitle: "", uploaderName: null });
  expect((await guest.request.get(`/api/tracks/${trackId}/points`)).status()).toBe(200);
  expect((await guest.request.get("/api/trips/acadia/geojson")).status()).toBe(404);

  await withDb((c) => c.query(`UPDATE "Photo" SET "activityId" = NULL WHERE id = $1`, [photoId]));

  // And nothing else of the trip: the trip is private and stays private to them.
  await guest.goto("/trips/acadia");
  await expect(guest).toHaveURL(/\/auth\/signin/);
  await guest.goto("/trips/acadia/photos");
  await expect(guest).toHaveURL(/\/auth\/signin/);

  // A new link retires the old one.
  await page.goto(`/trips/acadia/activities/${activityId}`);
  // Replacing a link that was sent out is asked about first; saying no changes nothing.
  page.once("dialog", (d) => d.dismiss());
  await page.getByTestId("activity-share-rotate").click();
  await expect(page.getByTestId("activity-shared")).toBeVisible();
  expect((await withDb((c) => c.query(`SELECT "shareToken" FROM "Activity" WHERE id = $1`, [activityId]))).rows[0].shareToken).toBe(token);
  page.once("dialog", (d) => d.accept());
  await page.getByTestId("activity-share-rotate").click();
  await expect(page.getByTestId("activity-shared")).toBeVisible();
  const stale = await anon.newPage();
  // A real 404, not a "Not found" page sent as 200: nothing streams before the link is found to be dead.
  expect((await stale.goto(`/share/a/${token}`))?.status()).toBe(404);
  await expect(stale.getByRole("heading", { name: "Ocean Path loop" })).toHaveCount(0);
  // The friend holding the old link is told what happened and what to do.
  await expect(stale.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
  expect((await stale.goto("/share/not-a-real-token"))?.status()).toBe(404);
  expect((await stale.goto("/trips/no-such-trip"))?.status()).toBe(404);

  // And stopping sharing closes it altogether.
  const fresh = (await withDb((c) => c.query(`SELECT "shareToken" FROM "Activity" WHERE id = $1`, [activityId]))).rows[0].shareToken as string;
  page.once("dialog", (d) => d.accept());
  await page.getByTestId("activity-share-off").click();
  await expect(page.getByTestId("activity-share-on")).toBeVisible();
  const gone = await anon.newPage();
  await gone.goto(`/share/a/${fresh}`);
  await expect(gone.getByRole("heading", { name: "Ocean Path loop" })).toHaveCount(0);
  await anon.close();
});

test("the helper writes an activity's description from its own photographs, and it travels with the link", async ({ browser, context, page }) => {
  await signIn(context, ADMIN);
  const act = await withDb((c) => c.query(`SELECT id FROM "Activity" WHERE title = 'Ocean Path loop' LIMIT 1`));
  const activityId = act.rows[0].id as string;
  const mine = await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = 'acadia' AND p.status = 'READY' AND p."trashedAt" IS NULL AND p."activityId" IS NULL ORDER BY p.id LIMIT 1`));
  const onIt = mine.rows[0].id as string;
  await withDb((c) => c.query(`UPDATE "Photo" SET "activityId" = $2 WHERE id = $1`, [onIt, activityId]));
  await withDb((c) => c.query(`UPDATE "Activity" SET description = NULL WHERE id = $1`, [activityId]));
  // The helper is offered only once an admin has opted in on the disclosure screen. That opt-in has its own test,
  // further down this file; here it is switched on directly and put back before leaving, so the order of the file
  // does not decide whether this button exists.
  await withDb((c) => c.query(`INSERT INTO "AppSetting" (id, "annotationOptInAt", "updatedAt") VALUES ('app', now(), now()) ON CONFLICT (id) DO UPDATE SET "annotationOptInAt" = now()`));

  await page.goto(`/trips/acadia/activities/${activityId}`);
  await page.getByTestId("activity-description-edit").click();
  // What the family types is a note for the helper, not a description to keep: it goes with the photographs.
  await page.getByTestId("activity-description-text").fill("It was Dad's birthday and we turned back at the fog.");
  page.once("dialog", (d) => d.accept());
  await page.getByTestId("activity-describe").click();
  // What comes back lands in the box, so it can be edited before it is kept.
  await expect(page.getByTestId("activity-description-text")).toHaveValue(/shore path/);
  await page.getByTestId("activity-description-save").click();
  await expect(page.getByTestId("activity-description")).toContainText(/shore path/);
  // It is the activity's own record, not a photograph's.
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT description FROM "Activity" WHERE id = $1`, [activityId]))).rows[0].description, { timeout: 15_000 })
    .toMatch(/shore path/);

  // What the helper wrote is a draft, not a verdict: it can be edited afterwards and the edit stands.
  await page.getByTestId("activity-description-edit").click();
  await page.getByTestId("activity-description-text").fill("We walked the shore path, and then we had chips.");
  await page.getByTestId("activity-description-save").click();
  await expect(page.getByTestId("activity-description")).toContainText("and then we had chips");

  // Whoever holds the activity's link reads it too. Wait for the page to show the link before reading it out of
  // the database: pressing the button starts a server action, and asking Postgres the instant after the click can
  // beat the write to it, which reads as a share that produced no token at all.
  await page.getByTestId("activity-share-on").click();
  await expect(page.getByTestId("activity-shared")).toBeVisible();
  const token = (await withDb((c) => c.query(`SELECT "shareToken" FROM "Activity" WHERE id = $1`, [activityId]))).rows[0].shareToken as string;
  expect(token).toBeTruthy();
  const anon = await browser.newContext();
  const guest = await anon.newPage();
  await guest.goto(`/share/a/${token}`);
  await expect(guest.getByTestId("activity-description")).toContainText(/shore path/);
  // And a stranger is never offered the button that spends money.
  await expect(guest.getByTestId("activity-describe")).toHaveCount(0);
  await anon.close();

  await withDb((c) => c.query(`UPDATE "Photo" SET "activityId" = NULL WHERE id = $1`, [onIt]));
  await withDb((c) => c.query(`UPDATE "Activity" SET "shareToken" = NULL WHERE id = $1`, [activityId]));
  await withDb((c) => c.query(`UPDATE "AppSetting" SET "annotationOptInAt" = NULL WHERE id = 'app'`));
});

test("a trip can say who was on it, and stops collecting everybody else's photographs", async ({ browser, context, page }) => {
  await signIn(context, ADMIN);
  const other = "e2e-outsider@example.com";

  // Nobody named yet: the album files by date alone, so somebody who was never in Maine collects the trip anyway.
  const outside = await browser.newContext();
  // Only an invited address may turn a sign-in link into an account.
  await inviteFor(other);
  await signIn(outside, other);
  const theirs = await outside.newPage();
  // A plain member sent away from the admin page is told why, not bounced home in silence.
  await theirs.goto("/admin");
  await expect(theirs.getByTestId("admins-only")).toBeVisible();
  await theirs.goto("/upload");
  await chooseFile(theirs, "photo-with-gps.jpg");
  await expect(theirs.getByTestId("upload-progress")).toHaveText("All 1 uploaded.", { timeout: 30_000 });
  const swept = await withDb((c) => c.query(`SELECT p.id, t.slug FROM "Photo" p LEFT JOIN "Trip" t ON t.id = p."tripId" JOIN "User" u ON u.id = p."uploaderId" WHERE u.email = $1 ORDER BY p."createdAt" DESC LIMIT 1`, [other]));
  expect(swept.rows[0].slug).toBe("acadia");
  await withDb((c) => c.query(`UPDATE "Photo" SET "trashedAt" = now() WHERE id = $1`, [swept.rows[0].id]));

  // Say who was on the trip: the admin, and not them.
  await page.goto("/trips/acadia/settings");
  await page.getByTestId("trip-who-open").click();
  await page.getByTestId("trip-who").getByLabel(ADMIN, { exact: true }).check();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page).toHaveURL(/saved=1/);
  const named = await withDb((c) => c.query(`SELECT u.email FROM "_TripParticipants" tp JOIN "User" u ON u.id = tp."B" JOIN "Trip" t ON t.id = tp."A" WHERE t.slug = 'acadia'`));
  expect(named.rows.map((r) => r.email)).toEqual([ADMIN]);

  // Another photograph from that day and place, uploaded by the same outsider, is no longer swept onto the trip.
  await theirs.goto("/upload");
  await chooseFile(theirs, "photo-with-gps.jpg");
  await expect(theirs.getByTestId("upload-progress")).toHaveText("All 1 uploaded.", { timeout: 30_000 });
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT p.status, p."tripId" FROM "Photo" p JOIN "User" u ON u.id = p."uploaderId" WHERE u.email = $1 AND p."trashedAt" IS NULL ORDER BY p."createdAt" DESC LIMIT 1`, [other]))).rows[0], { timeout: 30_000 })
    .toMatchObject({ status: "READY", tripId: null });

  // And the admin's own photographs still land on it, because they are named.
  await page.goto("/upload");
  await chooseFile(page, "photo-with-gps.jpg");
  await expect(page.getByTestId("upload-progress")).toHaveText("All 1 uploaded.", { timeout: 30_000 });
  const minePicked = await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "User" u ON u.id = p."uploaderId" WHERE u.email = $1 ORDER BY p."createdAt" DESC LIMIT 1`, [ADMIN]));
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT t.slug FROM "Photo" p LEFT JOIN "Trip" t ON t.id = p."tripId" WHERE p.id = $1`, [minePicked.rows[0].id]))).rows[0].slug, { timeout: 30_000 })
    .toBe("acadia");

  // Put it back to everybody, so the rest of the file sees the trip it expects.
  await page.goto("/trips/acadia/settings");
  await page.getByTestId("trip-who").getByLabel(ADMIN, { exact: true }).uncheck();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page).toHaveURL(/saved=1/);
  const cleared = await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "_TripParticipants"`));
  expect(cleared.rows[0].n).toBe(0);
  // Everything this test uploaded goes away again: later tests count what is on this trip.
  await withDb((c) => c.query(`DELETE FROM "Photo" p USING "User" u WHERE u.id = p."uploaderId" AND u.email = $1`, [other]));
  await withDb((c) => c.query(`DELETE FROM "Photo" WHERE id = $1`, [minePicked.rows[0].id]));
  await outside.close();
});

test("an activity on the list opens by pressing the card, not only its title", async ({ context, page }) => {
  await signIn(context, ADMIN);
  // A phone, which is where this was reported: the little map beside the title is hidden at this width, so before
  // the whole head of the card became a link there was nothing to press but the words themselves.
  await page.setViewportSize({ width: 390, height: 844 });
  // Put a photograph on the outing, since what was reported is not seeing them: the card must say there is one,
  // and pressing it must land somewhere they are.
  const act = await withDb((c) => c.query(`SELECT id FROM "Activity" WHERE title = 'Ocean Path loop' LIMIT 1`));
  const onIt = await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = 'acadia' AND p.status = 'READY' AND p."trashedAt" IS NULL AND p."activityId" IS NULL ORDER BY p.id LIMIT 1`));
  await withDb((c) => c.query(`UPDATE "Photo" SET "activityId" = $2 WHERE id = $1`, [onIt.rows[0].id, act.rows[0].id]));

  await page.goto("/trips/acadia/activities");
  const card = page.locator("article").first();
  // The card says what is inside it, which is the other half of "I do not see the photos".
  await expect(card).toContainText("1 photo");
  // Press the middle of the card, well away from the title.
  await card.click({ position: { x: 200, y: 120 } });
  await expect(page).toHaveURL(/\/trips\/acadia\/activities\/[a-z0-9]+$/);
  await expect(page.getByRole("heading", { name: "Ocean Path loop" })).toBeVisible();
  await expect(page.locator("li.tile-lazy").first()).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 720 });
  await withDb((c) => c.query(`UPDATE "Photo" SET "activityId" = NULL WHERE id = $1`, [onIt.rows[0].id]));
});

test("a photograph can be taken off an activity and stays on the trip", async ({ context, page }) => {
  await signIn(context, ADMIN);
  const act = await withDb((c) => c.query(`SELECT id FROM "Activity" WHERE title = 'Ocean Path loop' LIMIT 1`));
  const activityId = act.rows[0].id as string;
  const mine = await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = 'acadia' AND p.status = 'READY' AND p."trashedAt" IS NULL AND p."activityId" IS NULL ORDER BY p.id LIMIT 1`));
  const onIt = mine.rows[0].id as string;
  // The album files a photograph onto whichever outing was happening at the time. Two people on one afternoon do two
  // different things, so that guess has to be correctable from the activity's own page — not only by dragging on the
  // timeline, which a phone cannot do.
  await withDb((c) => c.query(`UPDATE "Photo" SET "activityId" = $2 WHERE id = $1`, [onIt, activityId]));

  await page.goto(`/trips/acadia/activities/${activityId}`);
  await page.getByTestId("activity-select").click();
  await page.locator(`li.tile-lazy:has(img[src*='/api/photos/${onIt}/']) button[aria-pressed]`).first().click();
  await page.getByTestId("take-off-activity").click();
  await expect(page.getByRole("status")).toContainText("still on the trip");
  await expect(page.locator(`li.tile-lazy:has(img[src*='/api/photos/${onIt}/'])`)).toHaveCount(0);

  const takenAt = (await withDb((c) => c.query(`SELECT "takenAt" FROM "Photo" WHERE id = $1`, [onIt]))).rows[0].takenAt;
  try {
    // Off the outing, still in the album: the trip keeps it, under its own day.
    const after = await withDb((c) => c.query(`SELECT "activityId", "tripId", "trashedAt", "activitySetById" FROM "Photo" WHERE id = $1`, [onIt]));
    expect(after.rows[0].activityId).toBeNull();
    expect(after.rows[0].trashedAt).toBeNull();
    expect(after.rows[0].tripId).not.toBeNull();
    // Recorded as somebody's choice, so saving the outing again does not put it straight back.
    expect(after.rows[0].activitySetById).not.toBeNull();
    await withDb((c) => c.query(`UPDATE "Photo" SET "takenAt" = a."startTime" FROM "Activity" a WHERE a.id = $2 AND "Photo".id = $1`, [onIt, activityId]));
    await page.goto(`/trips/acadia/activities/${activityId}?edit=1`);
    await page.getByRole("button", { name: "Save" }).click();
    await page.waitForURL(`**/activities/${activityId}`);
    expect((await withDb((c) => c.query(`SELECT "activityId" FROM "Photo" WHERE id = $1`, [onIt]))).rows[0].activityId).toBeNull();
  } finally {
    await withDb((c) => c.query(`UPDATE "Photo" SET "activityId" = NULL, "activitySetById" = NULL, "takenAt" = $2 WHERE id = $1`, [onIt, takenAt]));
  }
});

test("a photograph can be moved to the trash from an activity's own page", async ({ context, page }) => {
  await signIn(context, ADMIN);
  const act = await withDb((c) => c.query(`SELECT id FROM "Activity" WHERE title = 'Ocean Path loop' LIMIT 1`));
  const activityId = act.rows[0].id as string;
  const mine = await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = 'acadia' AND p.status = 'READY' AND p."trashedAt" IS NULL AND p."activityId" IS NULL ORDER BY p.id LIMIT 1`));
  const onIt = mine.rows[0].id as string;
  await withDb((c) => c.query(`UPDATE "Photo" SET "activityId" = $2 WHERE id = $1`, [onIt, activityId]));
  try {
    // A blurry shot seen while tidying an outing goes straight to the trash, without a trip to the trip's gallery.
    await page.goto(`/trips/acadia/activities/${activityId}`);
    await page.getByTestId("activity-select").click();
    await page.locator(`li.tile-lazy:has(img[src*='/api/photos/${onIt}/']) button[aria-pressed]`).first().click();
    await page.getByRole("button", { name: "Move to trash" }).click();
    await page.getByLabel("Why is it going to the trash?").selectOption("BLURRY");
    await page.getByRole("button", { name: "Move to trash" }).click();
    await expect(page.getByTestId("trash-undo")).toContainText("Moved 1 photo to the trash");
    await expect(page.locator(`li.tile-lazy:has(img[src*='/api/photos/${onIt}/'])`)).toHaveCount(0);
    const after = await withDb((c) => c.query(`SELECT "trashedAt", "trashReason" FROM "Photo" WHERE id = $1`, [onIt]));
    expect(after.rows[0].trashedAt).not.toBeNull();
    expect(after.rows[0].trashReason).toBe("BLURRY");
    // Changed their mind: Undo puts it straight back.
    await page.getByTestId("trash-undo").getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => (await withDb((c) => c.query(`SELECT "trashedAt" FROM "Photo" WHERE id = $1`, [onIt]))).rows[0].trashedAt, { timeout: 20_000 }).toBeNull();
  } finally {
    await withDb((c) => c.query(`UPDATE "Photo" SET "activityId" = NULL, "trashedAt" = NULL, "trashedById" = NULL, "trashReason" = NULL, "trashNote" = NULL WHERE id = $1`, [onIt]));
  }
});

test("a public trip's activity unfurls as that activity, with its own cover", async ({ browser }) => {
  const act = (await withDb((c) => c.query(`SELECT a.id, a."tripId", a."coverPhotoId" FROM "Activity" a WHERE a.title = 'Ocean Path loop' LIMIT 1`))).rows[0];
  const pic = (await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = 'acadia' AND p.status = 'READY' AND p."trashedAt" IS NULL AND p."activityId" IS NULL AND p.kind = 'PHOTO' ORDER BY p.id LIMIT 1`))).rows[0];
  const was = (await withDb((c) => c.query(`SELECT visibility FROM "Trip" WHERE id = $1`, [act.tripId]))).rows[0].visibility;
  await withDb((c) => c.query(`UPDATE "Photo" SET "activityId" = $2 WHERE id = $1`, [pic.id, act.id]));
  await withDb((c) => c.query(`UPDATE "Activity" SET "coverPhotoId" = $2 WHERE id = $1`, [act.id, pic.id]));
  await withDb((c) => c.query(`UPDATE "Trip" SET visibility = 'PUBLIC' WHERE id = $1`, [act.tripId]));
  const crawler = await browser.newContext({ userAgent: "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)" });
  try {
    // Pasting the walk's own address must show the walk, not the fortnight it sat in.
    const html = await (await crawler.request.get(`/trips/acadia/activities/${act.id}`)).text();
    expect(html).toContain('<meta property="og:title" content="Ocean Path loop"/>');
    const og = [...html.matchAll(/<meta property="og:image" content="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
    expect(og.length).toBe(1);
    expect(og[0]).toContain(`/api/photos/${pic.id}/preview`);
    const img = await crawler.request.get(og[0]);
    expect(img.ok()).toBe(true);
    expect(img.headers()["content-type"]).toBe("image/jpeg");
  } finally {
    await crawler.close();
    await withDb((c) => c.query(`UPDATE "Trip" SET visibility = $2 WHERE id = $1`, [act.tripId, was]));
    await withDb((c) => c.query(`UPDATE "Activity" SET "coverPhotoId" = $2 WHERE id = $1`, [act.id, act.coverPhotoId]));
    await withDb((c) => c.query(`UPDATE "Photo" SET "activityId" = NULL WHERE id = $1`, [pic.id]));
  }
});

test("the guide is a page anyone can read, with the same words available as a PDF", async ({ page }) => {
  // A guide nobody can reach is no guide. It is a page, linked from the menu, and open to anyone who gets as far
  // as the site — somebody who cannot sign in is exactly who needs to read how signing in works.
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Help" }).first()).toHaveAttribute("href", "/guide");
  await page.goto("/guide");
  await expect(page.getByRole("heading", { name: "Family Album", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Getting in/ })).toBeVisible();
  // The contents jump within the page rather than to another one.
  await page.getByRole("link", { name: "Fixing something that is wrong" }).click();
  await expect(page).toHaveURL(/#fixing$/);
  // And the printable copy is the same guide, one link away.
  await expect(page.getByTestId("guide-pdf")).toHaveAttribute("href", "/guide.pdf");
  const pdf = await page.request.get("/guide.pdf");
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toContain("pdf");
});

test("a collection gathers photos from two trips and can be shared by link", async ({ browser, context, page }) => {
  await signIn(context, ADMIN);
  await createTrip({ slug: "yosemite", title: "Yosemite", start: "2025-09-01", end: "2025-09-05", ownerEmail: ADMIN });
  await page.goto("/upload?trip=yosemite");
  await chooseFile(page, "photo-no-gps.jpg");
  await expect(page.locator("img[src*='/api/photos/']")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("upload-progress")).toHaveText("All 1 uploaded.");

  await page.goto("/collections/new");
  await page.getByLabel("Title").fill("Best of 2025");
  await page.getByRole("button", { name: "Create collection" }).click();
  await expect(page).toHaveURL(/\/collections\/best-of-2025$/);
  await expect(page.getByRole("heading", { name: "Best of 2025" })).toBeVisible();

  // The first photo uploaded to each of the two trips, whatever else has landed on them by now.
  const photos = await withDb((c) => c.query('SELECT DISTINCT ON (t.slug) p.id, t.slug FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug IN (\'acadia\', \'yosemite\') ORDER BY t.slug, p."createdAt"'));
  expect(photos.rows).toHaveLength(2);
  // One photo through the item's own collections field, the other through the collection's "Add existing photos".
  await page.goto(`/photos/${photos.rows[0].id}`);
  await page.waitForLoadState("networkidle");
  // The field searches rather than listing every collection there is: type, then take the hit.
  const collectionField = page.getByTestId("collection-multi-picker");
  await collectionField.getByRole("combobox").fill("Best of");
  await collectionField.getByRole("option", { name: /Best of 2025/ }).click();
  await expect(collectionField.getByRole("listitem").filter({ hasText: "Best of 2025" })).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // Wait for the save to land before reloading, or the reload cancels the form post that is still in flight.
  await expect
    .poll(async () => (await withDb((c) => c.query('SELECT count(*)::int AS n FROM "CollectionItem" WHERE "photoId" = $1', [photos.rows[0].id]))).rows[0].n, { timeout: 20_000 })
    .toBe(1);
  // What the photo is in comes back as a chip that is also the way into the collection, without the rest of the
  // library alongside it.
  await page.reload();
  await expect(page.getByTestId("collection-multi-picker").getByRole("link", { name: "Best of 2025" })).toHaveAttribute("href", "/collections/best-of-2025");
  await expect(page.getByTestId("collection-multi-picker").getByRole("listitem").filter({ hasText: "Best of 2025" })).toBeVisible();
  await page.goto("/collections/best-of-2025");
  await page.getByRole("link", { name: "Add existing photos" }).first().click();
  await expect(page).toHaveURL(/\/collections\/best-of-2025\/add$/);
  const picker = page.getByTestId("add-photos");
  await expect(picker.getByText("1 item to choose from")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await picker.locator(`button:has(img[src*='/api/photos/${photos.rows[1].id}/'])`).click();
  await expect(picker.getByText("1 selected")).toBeVisible();
  await picker.getByRole("button", { name: /Add 1 to collection/ }).click();
  await expect(page).toHaveURL(/\/collections\/best-of-2025\/photos\?added=1$/);
  await expect(page.getByRole("status")).toContainText("Added 1 photo");
  await expect(page.getByRole("heading", { name: /2 items/ })).toBeVisible();
  // The picker filters by date and searches descriptions as well as captions, and says in words what it is showing.
  await page.goto("/collections/best-of-2025/add?from=2001-01-01&to=2001-01-02");
  await expect(page.getByTestId("add-photos").getByText(/0 items to choose from/)).toBeVisible();
  await expect(page.getByTestId("add-photos").getByText(/2001-01-01 to 2001-01-02/)).toBeVisible();

  await page.goto("/collections/best-of-2025/settings");
  await page.getByLabel("Anyone with the link").check();
  // Sharing private-trip photos by link widens their exposure, so the form asks first.
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Save changes" }).click();
  const shareUrl = (await page.getByTestId("copy-link").getByRole("textbox").first().inputValue()).trim();
  expect(shareUrl).toMatch(/\/share\/c\//);

  const anon = await browser.newContext();
  const anonPage = await anon.newPage();
  await anonPage.goto("/collections/best-of-2025");
  await expect(anonPage).toHaveURL(/\/auth\/signin/);
  await anonPage.goto(shareUrl);
  await expect(anonPage.getByText("Shared with you")).toBeVisible();
  await expectOneSetOfMetadata(anonPage);
  const imgs = anonPage.locator("img[src*='/api/photos/']");
  await expect(imgs).toHaveCount(2);
  for (const img of await imgs.all()) await expect.poll(async () => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await expect(anonPage.getByRole("link", { name: "Settings" })).toHaveCount(0);
  const ogImage = await anonPage.locator('meta[property="og:image"]').getAttribute("content");
  expect(ogImage).toContain("kind=collection");
  const crawler = await browser.newContext();
  expect((await crawler.request.get(ogImage!)).ok()).toBe(true);
  await crawler.close();
  await anon.close();
});

test("exposure warnings fire when widening and when lowering, and bulk actions attach photos", async ({ browser, context, page }) => {
  await signIn(context, ADMIN);

  // Raising the collection to PUBLIC exposes private-trip photos: the settings page warns and asks to confirm.
  await page.goto("/collections/best-of-2025/settings");
  await page.getByLabel(/^Public/).check();
  await expect(page.getByRole("note")).toContainText("anyone on the internet");
  let dialogText = "";
  page.once("dialog", (d) => { dialogText = d.message(); void d.accept(); });
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Share", { exact: true })).toBeVisible();
  expect(dialogText).toContain("anyone on the internet");

  // Lowering: Acadia is private, but its photo sits in the now-public collection, so the trip settings say so.
  //
  // Wait for that to be true before asking the page about it. The collection was filled through the interface by
  // the test before this one, and asserting on the page while the album was still catching up read as the warning
  // being missing when it was the photograph that had not arrived.
  await expect
    .poll(async () => (await withDb((c) => c.query(`
      SELECT count(*)::int AS n FROM "CollectionItem" ci
      JOIN "Collection" c ON c.id = ci."collectionId"
      JOIN "Photo" p ON p.id = ci."photoId"
      JOIN "Trip" t ON t.id = p."tripId"
      WHERE c.slug = 'best-of-2025' AND t.slug = 'acadia' AND p."trashedAt" IS NULL`))).rows[0].n, { timeout: 20_000, intervals: [500] })
    .toBeGreaterThan(0);
  await page.goto("/trips/acadia/settings");
  await expect(page.getByText("Still visible elsewhere")).toBeVisible();
  await expect(page.getByText(/also in the public collection Best of 2025/)).toBeVisible();

  // A photo with no date lands nowhere; attach it from the unassigned gallery, with a warning when the target is public.
  await page.goto("/upload");
  await chooseFile(page, "photo-no-exif.jpg");
  await expect(page.locator("img[src*='/api/photos/']")).toBeVisible({ timeout: 30_000 });
  await page.goto("/photos");
  await expect(page.getByRole("heading", { name: "Photos without a trip" })).toBeVisible();
  await page.getByRole("button", { name: "Select photos" }).click();
  await page.locator("li button").first().click();
  // Tabbing past the picker closes its list rather than leaving it over the buttons that follow (#129).
  const collectionPicker = page.getByLabel("Add to collection…");
  await collectionPicker.focus();
  await expect(collectionPicker).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Tab");
  await expect(collectionPicker).toHaveAttribute("aria-expanded", "false");
  // The picker searches instead of listing everything; typing a couple of letters is enough.
  await page.getByLabel("Add to collection…").fill("Best of");
  await page.getByRole("option", { name: /Best of 2025/ }).click();
  dialogText = "";
  page.once("dialog", (d) => { dialogText = d.message(); void d.accept(); });
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("1 photo added to Best of 2025.");
  expect(dialogText).toContain("only family members could see");
  await page.getByRole("button", { name: "Select photos" }).click();
  await page.locator("li button").first().click();
  await page.getByLabel("Add to trip…").fill("Yosem");
  await page.getByRole("option", { name: /Yosemite/ }).click();
  await page.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("moved");
  await page.goto("/trips/yosemite/photos");
  await expect(page.getByRole("heading", { name: /2 photos/ })).toBeVisible();

  // Uploader names are a members-only layer.
  await page.goto("/collections/best-of-2025/photos");
  await page.locator("li button").first().click();
  await expect(page.getByText(`Uploaded by ${ADMIN_LABEL}`).first()).toBeVisible();
  const anon = await browser.newContext();
  const anonPage = await anon.newPage();
  await anonPage.goto("/collections/best-of-2025/photos");
  await expect(anonPage.locator("img[src*='/api/photos/']").first()).toBeVisible();
  await anonPage.locator("li button").first().click();
  await expect(anonPage.getByRole("dialog")).toBeVisible();
  await expect(anonPage.getByText(/Uploaded by/)).toHaveCount(0);
  await anon.close();
});

test("a trip and a collection are described in the same box, by hand or by the helper", async ({ context, page }) => {
  await signIn(context, ADMIN);
  const before = (await withDb((c) => c.query(`SELECT description FROM "Trip" WHERE slug = 'acadia'`))).rows[0].description as string | null;
  // The same switch the activity's description needs, set here and put back, so the order of this file does not
  // decide whether the helper is on offer.
  await withDb((c) => c.query(`INSERT INTO "AppSetting" (id, "annotationOptInAt", "updatedAt") VALUES ('app', now(), now()) ON CONFLICT (id) DO UPDATE SET "annotationOptInAt" = now()`));

  // A trip: written by hand, in the header where it is read, rather than on the settings form.
  await page.goto("/trips/acadia");
  await page.getByTestId("trip-description-edit").click();
  await page.getByTestId("trip-description-text").fill("Two weeks of fog and lobster rolls.");
  await page.getByTestId("trip-description-save").click();
  await expect(page.getByTestId("trip-description")).toContainText("fog and lobster rolls");
  // It is the trip's own record, and it is what a link to the trip now says about it.
  expect((await withDb((c) => c.query(`SELECT description FROM "Trip" WHERE slug = 'acadia'`))).rows[0].description).toContain("lobster rolls");

  // A collection: the helper writes it, around what the family typed first.
  await page.goto("/collections/best-of-2025");
  await page.getByTestId("collection-description-edit").click();
  await page.getByTestId("collection-description-text").fill("The ones we would show anybody.");
  page.once("dialog", (d) => d.accept());
  await page.getByTestId("collection-describe").click();
  await expect(page.getByTestId("collection-description-text")).toHaveValue(/year worth keeping/);
  await page.getByTestId("collection-description-save").click();
  await expect(page.getByTestId("collection-description")).toContainText(/year worth keeping/);

  // Saving closes the box, and with it the button that spends money; what is left is the paragraph.
  await expect(page.getByTestId("collection-description-text")).toHaveCount(0);
  await expect(page.getByTestId("collection-describe")).toHaveCount(0);

  await withDb((c) => c.query(`UPDATE "Trip" SET description = $1 WHERE slug = 'acadia'`, [before]));
  await withDb((c) => c.query(`UPDATE "Collection" SET description = NULL WHERE slug = 'best-of-2025'`));
  await withDb((c) => c.query(`UPDATE "AppSetting" SET "annotationOptInAt" = NULL WHERE id = 'app'`));
});

test("a YouTube link becomes an embedded video with a stored poster and a click-to-play facade", async ({ context, page }) => {
  await signIn(context, ADMIN);
  await page.goto("/trips/yosemite/photos");
  await page.getByRole("button", { name: "Add a YouTube video" }).click();
  await page.getByLabel("YouTube link").fill("https://youtu.be/dQw4w9WgXcQ?si=abc");
  await page.getByLabel("Date it was filmed").fill("2025-09-03");
  await page.getByRole("button", { name: "Add video" }).click();
  await expect(page.getByRole("status")).toContainText("Added Mock video dQw4w9WgXcQ");
  // The poster is made in the background and the gallery is server-rendered, so reload until it is there.
  const tile = page.locator("li", { hasText: "video" }).first();
  await expect
    .poll(async () => {
      await page.reload();
      return tile.locator("img[src*='/api/photos/']").count();
    }, { timeout: 30_000, intervals: [1000] })
    .toBe(1);
  await expect(page.getByRole("heading", { name: /3 photos/ })).toBeVisible();
  await tile.locator("button:not([data-testid='favorite-photo'])").first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Playing sends your request to YouTube")).toBeVisible();
  await expect(dialog.locator("iframe")).toHaveCount(0);
  await dialog.getByRole("button", { name: /^Play / }).click();
  await expect(dialog.locator("iframe")).toHaveAttribute("src", /youtube-nocookie\.com\/embed\/dQw4w9WgXcQ/);
  const csp = (await context.request.get("/trips/yosemite/photos")).headers()["content-security-policy"];
  expect(csp).toContain("frame-src https://www.youtube-nocookie.com");

  // A link to a video that is gone is refused before anything is stored.
  await page.goto("/upload");
  await page.getByRole("button", { name: "Add a YouTube video" }).click();
  await page.getByLabel("YouTube link").fill("https://www.youtube.com/watch?v=gonegonegon");
  await page.getByRole("button", { name: "Add video" }).click();
  await expect(page.getByText("private, deleted, or cannot be embedded")).toBeVisible();
});

test("a short clip is transcoded with a poster and streams with range requests; a long one is refused before upload", async ({ context, page }) => {
  await signIn(context, ADMIN);
  await page.goto("/upload?trip=yosemite");
  await chooseFile(page, "long-clip.mp4");
  // Refused either way, and the member is told the same thing either way — which is the promise worth testing.
  await expect(page.getByRole("alert").getByText(/limited to 90 seconds/)).toBeVisible({ timeout: 90_000 });
  await chooseFile(page, "clip.mp4");
  await expect(page.locator("img[src*='/api/photos/']")).toBeVisible({ timeout: 90_000 });

  const rows = await withDb((c) => c.query('SELECT id, status, error, "durationS" FROM "Photo" WHERE kind = $1 ORDER BY "createdAt"', ["VIDEO"]));
  const ready = rows.rows.filter((r) => r.status === "READY");
  const refused = rows.rows.filter((r) => r.status === "FAILED");
  // Which of the two refusals happens depends on whether the browser can decode H.264 and read the length: one
  // build refuses before sending a byte, another sends it and the server refuses. So the guarantee is stated as
  // the album keeps the short clip and nothing else — never as which of the two paths the refusal took.
  expect(ready).toHaveLength(1);
  expect(refused.length).toBeLessThanOrEqual(1);
  if (refused.length) expect(refused[0].error).toContain("limited to 90 seconds");
  expect(rows.rows).toHaveLength(ready.length + refused.length);
  expect(Number(ready[0].durationS)).toBeGreaterThan(1.5);
  const videoUrl = `/api/photos/${ready[0].id}/video`;
  const partial = await context.request.get(videoUrl, { headers: { range: "bytes=0-99" } });
  expect(partial.status()).toBe(206);
  expect(partial.headers()["content-range"]).toMatch(/^bytes 0-99\//);
  expect((await partial.body()).length).toBe(100);
  await page.goto("/trips/yosemite/photos");
  await page.locator("li", { hasText: "0:02" }).first().locator("button:not([data-testid='favorite-photo'])").first().click();
  await expect(page.getByRole("dialog").locator("video")).toHaveAttribute("src", /\/video\?v=/);
});

test("notes from the review screen and the item page are searchable, within what each viewer may see", async ({ browser, context, page }) => {
  await signIn(context, ADMIN);
  const acadia = await withDb((c) => c.query('SELECT p.id FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = $1', ["acadia"]));
  await page.goto(`/review?ids=${acadia.rows[0].id}`);
  await expect(page.getByRole("heading", { name: "Review this upload" })).toBeVisible();
  await page.getByLabel(/^Notes for/).fill("lobster rolls on the mail boat");
  await page.getByRole("button", { name: "Set note" }).click();
  await expect(page.getByRole("status")).toContainText("Set the note on 1 item");
  await page.getByRole("button", { name: /Mark all 1 reviewed/ }).click();
  await expect(page.getByRole("status")).toContainText("marked reviewed");

  await page.goto("/search?q=lobster");
  await expect(page.getByRole("status")).toContainText("1 result");
  await expect(page.getByText(`Uploaded by ${ADMIN_LABEL}`).first()).toBeVisible();
  await page.goto("/search?q=Mock+video");
  await expect(page.getByRole("status")).toContainText("1 result");

  // Anonymous: the Acadia photo is public through the collection, but "lobster" is only in its notes, which are the
  // family's; the YouTube video sits on a private trip.
  const anon = await browser.newContext();
  const anonPage = await anon.newPage();
  await anonPage.goto("/search?q=lobster");
  await expect(anonPage.getByRole("status")).toContainText("Nothing matches");
  await expect(anonPage.getByText(/Uploaded by/)).toHaveCount(0);
  await expect(anonPage.getByLabel("Uploaded by")).toHaveCount(0);
  await anonPage.goto("/search?q=Mock+video");
  await expect(anonPage.getByRole("status")).toContainText("Nothing matches");
  await anon.close();
});

test("the AI helper describes reviewed items once an admin opts in, and opted-out trips are never sent", async ({ context, page }) => {
  // Two whole backfills, each waiting on a batch poll that runs on a thirty-second schedule: the default minute is
  // not enough for the work this asks for, whatever the machine is doing.
  test.setTimeout(240_000);
  await signIn(context, ADMIN);
  await page.goto("/admin");
  // Exactly the badge on the annotation panel: the Admin page is long, and a loose match finds other prose.
  await expect(page.getByText("nothing is sent", { exact: true })).toBeVisible();
  // The test album's storage belongs to its database: the reset keeps the install marker in step.
  await expect(page.getByTestId("install-identity-problem")).toHaveCount(0);
  await page.getByRole("button", { name: "Turn on annotation" }).click();
  await expect(page.getByText("sending new items after review")).toBeVisible();

  // Opt the Yosemite trip out before anything is described, then review everything.
  await page.goto("/trips/yosemite/settings");
  await page.getByLabel("Never send to the AI helper").check();
  await expect(page.getByLabel("Never send to the AI helper")).toBeChecked();
  await page.goto("/review");
  await page.getByRole("button", { name: /Mark all \d+ reviewed/ }).click();
  // Once everything is reviewed the queue page re-renders empty.
  await expect(page.getByText("0 items nobody has reviewed yet.")).toBeVisible();

  // The Acadia photo (already reviewed earlier) is described on demand; the mock answers with the recorded record.
  const acadia = await withDb((c) => c.query('SELECT p.id FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = $1', ["acadia"]));
  await page.goto(`/photos/${acadia.rows[0].id}`);
  await page.getByRole("button", { name: "Describe now" }).click();
  await expect
    .poll(async () => {
      await page.reload();
      return page.getByText("written by the AI helper").count();
    }, { timeout: 30_000, intervals: [1000] })
    .toBe(1);
  await expect(page.getByLabel("Caption", { exact: true }).nth(1)).toHaveValue("Lobster rolls on the mail boat");
  // The item has notes, so the helper's title is the family's: it heads the page and its tab for a member, and is
  // offered beside the empty title box rather than put in it, where anybody who may see the item would read it.
  await expect(page.getByTestId("photo-title")).toHaveText("Mail boat lunch");
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Title", { exact: true })).toHaveAttribute("placeholder", "Mail boat lunch");
  await expect(page.getByTestId("photo-members-title")).toContainText("Mail boat lunch");
  await expect(page).toHaveTitle(/Mail boat lunch/);
  await page.goto("/search?q=seafood");
  await expect(page.getByRole("status")).toContainText("1 result");

  // Nothing on the opted-out trip was sent, even though it was reviewed.
  const yosemite = await withDb((c) => c.query('SELECT p."annotatedAt", p.annotation FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = $1', ["yosemite"]));
  expect(yosemite.rows.length).toBeGreaterThan(0);
  expect(yosemite.rows.every((r) => r.annotatedAt === null && r.annotation === null)).toBe(true);
  const yid = await withDb((c) => c.query('SELECT p.id FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = $1 AND p.kind = $2 LIMIT 1', ["yosemite", "PHOTO"]));
  await page.goto(`/photos/${yid.rows[0].id}`);
  await expect(page.getByText("Not sent to the AI helper.")).toBeVisible();

  // Let Yosemite be described again, then a backfill over everything sends only what is eligible, through the (mock) Batches API.
  await page.goto("/trips/yosemite/settings");
  await page.getByLabel("Never send to the AI helper").uncheck();
  await expect(page.getByLabel("Never send to the AI helper")).not.toBeChecked();
  await page.goto("/admin");
  await page.getByRole("button", { name: "Estimate" }).click();
  const status = page.getByRole("status").first();
  await expect(status).toContainText("would be sent");
  const count = Number((await status.textContent())!.match(/(\d+) items? would be sent/)![1]);
  expect(count).toBeGreaterThan(0);
  await page.getByLabel(`Type ${count} to confirm`).fill(String(count));
  await page.getByRole("button", { name: "Send to the helper" }).click();
  await expect(page.getByText("Backfill submitted")).toBeVisible();
  await expect
    .poll(async () => (await withDb((c) => c.query('SELECT status, succeeded FROM "AnnotationBatch" ORDER BY "createdAt" DESC LIMIT 1'))).rows[0], { timeout: 120_000, intervals: [1500] })
    .toMatchObject({ status: "ENDED", succeeded: count });
  const described = await withDb((c) => c.query('SELECT count(*)::int AS n FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = $1 AND p."annotatedAt" IS NOT NULL', ["yosemite"]));
  expect(described.rows[0].n).toBe(count);

  // An item with no location of its own is placed by the same pass, and the page says the pin is a guess.
  const guessed = await withDb((c) => c.query(`SELECT id, lat, "placeEstimateName" FROM "Photo" WHERE "gpsSource" = 'ESTIMATE' LIMIT 1`));
  expect(guessed.rows[0].placeEstimateName).toBe("Inner Harbor, Baltimore");
  await page.goto(`/photos/${guessed.rows[0].id}`);
  const guessedPlace = page.getByTestId("place-editor");
  await expect(guessedPlace.getByText("estimated from the photo")).toBeVisible();
  await expect(guessedPlace.getByText(/Inner Harbor, Baltimore · fairly sure · within about 800 m/)).toBeVisible();
  await expect(guessedPlace.getByText("the Domino Sugar sign across the water")).toBeVisible();
  // Accepting it keeps the position but stops it being a guess, and records who agreed.
  await guessedPlace.getByRole("button", { name: "Use this place" }).click();
  await expect(guessedPlace.getByText(`set by ${ADMIN_LABEL}`)).toBeVisible();
  const accepted = await withDb((c) => c.query('SELECT lat, "gpsSource" FROM "Photo" WHERE id = $1', [guessed.rows[0].id]));
  expect(accepted.rows[0]).toMatchObject({ gpsSource: "MANUAL", lat: guessed.rows[0].lat });

  // A library described before places were ever estimated (nobody has set this one's place by hand either, which
  // the pass would respect): the place-only pass asks about it without touching its
  // description, and its answer (a different landmark in the stand-in) is what lands.
  await withDb((c) => c.query(`UPDATE "Photo" SET lat = NULL, lng = NULL, "gpsSource" = NULL, "placeSetById" = NULL, "placeEstimatedAt" = NULL, "placeEstimateName" = NULL WHERE id = $1`, [guessed.rows[0].id]));
  await page.goto("/admin");
  // Chosen only once the page has hydrated: React sets a controlled select back to its own state as it hydrates, so
  // a choice made before that is quietly undone and the estimate is for describing instead.
  await page.waitForLoadState("networkidle");
  await page.getByLabel("What to ask for").selectOption("place");
  await expect(page.getByLabel("What to ask for")).toHaveValue("place");
  await page.getByRole("button", { name: "Estimate" }).click();
  await expect(status).toContainText("would be sent");
  const places = Number((await status.textContent())!.match(/(\d+) items? would be sent/)![1]);
  expect(places).toBeGreaterThan(0);
  await page.getByLabel(`Type ${places} to confirm`).fill(String(places));
  await page.getByRole("button", { name: "Send to the helper" }).click();
  await expect(page.getByText("Backfill submitted")).toBeVisible();
  await expect
    // The results are applied by a poll job on a thirty-second schedule, so allow for missing one and waiting out
    // the next: forty-five seconds is one tick of slack, which is none at all.
    .poll(async () => (await withDb((c) => c.query('SELECT "placeEstimateName", "gpsSource" FROM "Photo" WHERE id = $1', [guessed.rows[0].id]))).rows[0], { timeout: 120_000, intervals: [1500] })
    .toMatchObject({ placeEstimateName: "Washington Monument", gpsSource: "ESTIMATE" });
});

test("uploads get embeddings from the sidecar and the review screen suggests where they belong", async ({ context, page }) => {
  await signIn(context, ADMIN);
  // A photo taken on 12 August 2025 near Bar Harbor, left without a trip: Acadia (10–16 Aug) should be suggested.
  await page.goto("/upload");
  await chooseFile(page, "photo-with-gps.jpg");
  await expect(page.locator("img[src*='/api/photos/']")).toBeVisible({ timeout: 30_000 });
  const fresh = await withDb((c) => c.query('SELECT id FROM "Photo" WHERE "originalName" = $1 ORDER BY "createdAt" DESC LIMIT 1', ["photo-with-gps.jpg"]));
  const id = fresh.rows[0].id as string;
  // The photo matched Acadia by date; move it off so the suggestion has something to suggest.
  await withDb((c) => c.query('UPDATE "Photo" SET "tripId" = NULL WHERE id = $1', [id]));
  await page.goto(`/review?ids=${id}`);
  const suggestion = page.getByRole("button", { name: /Add to trip Acadia/ }).first();
  // Background jobs on a fresh upload can still be writing; the suggestion appears once the row settles.
  // The embedding waits its turn behind other heavy jobs (a transcode from an earlier test can hold the lock), so allow for that.
  await expect.poll(async () => { await page.reload(); return suggestion.count(); }, { timeout: 45_000, intervals: [1000] }).toBe(1);
  await page.waitForLoadState("networkidle");
  await expect(suggestion).toContainText("taken during the trip");
  await suggestion.click();
  // The server re-renders without the suggestion once the item is filed, so check the outcome itself.
  await expect
    .poll(async () => (await withDb((c) => c.query('SELECT t.slug FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE p.id = $1', [id]))).rows[0]?.slug, { timeout: 15_000, intervals: [500] })
    .toBe("acadia");
  await expect
    .poll(async () => (await withDb((c) => c.query('SELECT ("embedding" IS NOT NULL) AS e FROM "Photo" WHERE id = $1', [id]))).rows[0].e, { timeout: 30_000, intervals: [1000] })
    .toBe(true);
});

test("faces are found once an admin opts in, named with consent recorded, shown to members only, and forgotten on request", async ({ browser, context, page }) => {
  await signIn(context, ADMIN);
  await page.goto("/admin");
  await expect(page.getByText("not scanning")).toBeVisible();
  await page.getByRole("button", { name: "Turn on face detection" }).click();
  await expect(page.getByText("scanning new photos")).toBeVisible();

  // The sweep only runs every few minutes; a fresh upload is scanned right away.
  await page.goto("/upload");
  await chooseFile(page, "photo-with-gps.jpg");
  await expect(page.locator("img[src*='/api/photos/']")).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => (await withDb((c) => c.query('SELECT count(*)::int AS n FROM "Face"'))).rows[0].n, { timeout: 30_000, intervals: [1000] })
    .toBeGreaterThan(0);

  await page.goto("/people");
  await expect(page.getByText(/face(s)? that look alike/).first()).toBeVisible();
  const form = page.locator("form").filter({ hasText: "Name these faces" }).first();
  await form.getByRole("textbox", { name: "Name", exact: true }).fill("Grandma Jo");
  await form.getByRole("textbox", { name: "Birthday" }).fill("1946-03-02");
  await form.getByRole("checkbox", { name: /Recognize this person/ }).check();
  await form.getByRole("button", { name: "Name these faces" }).click();
  await expect(page.getByRole("link", { name: /Grandma Jo/ })).toBeVisible();
  await expect(page.getByText("found in new photos · by birthday")).toBeVisible();
  const person = await withDb((c) => c.query('SELECT id, "faceIndexing", "faceIndexingSetById" FROM "Person" WHERE name = $1', ["Grandma Jo"]));
  expect(person.rows[0].faceIndexing).toBe(true);
  expect(person.rows[0].faceIndexingSetById).toBeTruthy();
  const kept = await withDb((c) => c.query('SELECT count(*)::int AS n FROM "Face" WHERE "personId" = $1 AND embedding IS NOT NULL', [person.rows[0].id]));
  expect(kept.rows[0].n).toBeGreaterThan(0);

  // Members see the name; anonymous visitors never do, even on a public collection.
  await page.goto(`/people/${person.rows[0].id}`);
  await expect(page.getByRole("heading", { name: "Grandma Jo" })).toBeVisible();
  await page.goto("/search?q=Grandma");
  await expect(page.getByRole("status")).toContainText(/\d+ result/);
  const anon = await browser.newContext();
  const anonPage = await anon.newPage();
  await anonPage.goto(`/people/${person.rows[0].id}`);
  await expect(anonPage).toHaveURL(/\/auth\/signin/);
  await anonPage.goto("/search?q=Grandma");
  await expect(anonPage.getByRole("status")).toContainText("Nothing matches");
  await anon.close();

  // Forgetting deletes the templates and the appearance record.
  await page.goto(`/people/${person.rows[0].id}`);
  // The question says what the chosen mode takes: by default the person page and the tags as well as the face data.
  let forgetQuestion = "";
  // The button is named for the mode chosen, and follows the choice.
  await page.getByLabel("Keep the name on the photos already confirmed").check();
  await expect(page.getByRole("button", { name: "Forget face data, keep the name" })).toBeVisible();
  await page.getByLabel("Also remove the record of which photos they appear in").check();
  page.once("dialog", (d) => { forgetQuestion = d.message(); void d.accept(); });
  await page.getByRole("button", { name: "Forget completely" }).click();
  await expect
    .poll(async () => (await withDb((c) => c.query('SELECT count(*)::int AS n FROM "Face" WHERE "personId" = $1', [person.rows[0].id]))).rows[0].n, { timeout: 15_000 })
    .toBe(0);
  expect(forgetQuestion).toContain("person page");
  await expect(page.getByTestId("forget-done")).toBeVisible();
  const clusters = await withDb((c) => c.query('SELECT count(*)::int AS n FROM "FaceCluster" WHERE "personId" = $1', [person.rows[0].id]));
  expect(clusters.rows[0].n).toBe(0);
});

test("a consented person is proposed on the next upload, names in the notes propose people and pets, and pets are tagged from the lightbox", async ({ page, context }) => {
  await signIn(context, ADMIN);
  await page.goto("/admin");
  await expect(page.getByText(/scanning new photos|not scanning/)).toBeVisible();
  if (await page.getByRole("button", { name: "Turn on face detection" }).isVisible()) await page.getByRole("button", { name: "Turn on face detection" }).click();
  await expect(page.getByText("scanning new photos")).toBeVisible();

  // Name the first face as a consented adult.
  await page.goto("/upload");
  await chooseFile(page, "photo-with-gps.jpg");
  await expect(page.locator("img[src*='/api/photos/']")).toBeVisible({ timeout: 30_000 });
  // Detection waits its turn behind every other heavy job (transcodes, embeddings, animals), so allow for a queue.
  await expect.poll(async () => (await withDb((c) => c.query('SELECT count(*)::int AS n FROM "Face" WHERE status = $1', ["DETECTED"]))).rows[0].n, { timeout: 60_000 }).toBeGreaterThan(0);
  await page.goto("/people");
  const form = page.locator("form").filter({ hasText: "Name these faces" }).first();
  await form.getByRole("textbox", { name: "Name", exact: true }).fill("Uncle Dan");
  await form.getByRole("textbox", { name: "Birthday" }).fill("1970-01-15");
  await form.getByRole("checkbox", { name: /Recognize this person/ }).check();
  await form.getByRole("button", { name: "Name these faces" }).click();
  await expect(page.getByRole("link", { name: /Uncle Dan/ })).toBeVisible();

  // The mock sidecar returns the same face for the same picture, so the next upload of that image is a match.
  await page.goto("/upload");
  await chooseFile(page, "photo-with-gps.jpg");
  await expect(page.locator("img[src*='/api/photos/']")).toBeVisible({ timeout: 30_000 });
  const ids = await page.getByRole("link", { name: /Add notes and file/ }).getAttribute("href");
  await page.goto(ids!);
  await expect.poll(async () => { await page.reload(); return page.getByText(/Probably/).count(); }, { timeout: 60_000, intervals: [1500] }).toBeGreaterThan(0);
  await expect(page.getByTestId("proposal").first()).toContainText("Uncle Dan");
  const danConfirmed = async () => (await withDb((c) => c.query('SELECT count(*)::int AS n FROM "Face" f JOIN "Person" p ON p.id = f."personId" WHERE p.name = $1 AND f.status = $2', ["Uncle Dan", "CONFIRMED"]))).rows[0].n === 2;
  await clickUntil(page, () => page.getByRole("button", { name: /Yes, that's Uncle/ }), danConfirmed);
  await page.reload();
  await expect(page.getByTestId("proposal")).toHaveCount(0);
  const eras = await withDb((c) => c.query('SELECT "ageBandMin", "ageBandMax" FROM "FaceCluster" fc JOIN "Person" p ON p.id = fc."personId" WHERE p.name = $1', ["Uncle Dan"]));
  expect(eras.rows.length).toBe(1);

  // Pets: add one, then a note naming it proposes it; tag another from the lightbox; search finds both.
  await page.goto("/people");
  const petForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Add pet" }) });
  await petForm.locator("#pet-name").fill("Biscuit");
  await petForm.locator("#pet-species").selectOption("DOG");
  await petForm.getByRole("button", { name: "Add pet" }).click();
  await expect(page.getByRole("link", { name: /Biscuit/ })).toBeVisible();
  await page.goto("/upload");
  await chooseFile(page, "photo-no-gps.jpg");
  await expect(page.locator("img[src*='/api/photos/']")).toBeVisible({ timeout: 30_000 });
  const ids2 = await page.getByRole("link", { name: /Add notes and file/ }).getAttribute("href");
  await page.goto(ids2!);
  await page.getByLabel(/Notes for/).fill("Biscuit asleep on the porch");
  await page.getByRole("button", { name: "Set note" }).click();
  await expect.poll(async () => { await page.reload(); return page.getByText(/Probably Biscuit/).count(); }, { timeout: 30_000, intervals: [1500] }).toBe(1);
  const biscuitConfirmed = async () => (await withDb((c) => c.query('SELECT count(*)::int AS n FROM "Face" f JOIN "Person" p ON p.id = f."personId" WHERE p.name = $1 AND f.status = $2', ["Biscuit", "CONFIRMED"]))).rows[0].n === 1;
  await clickUntil(page, () => page.getByRole("button", { name: /Yes, that's Biscuit/ }), biscuitConfirmed);
  // The two fixture images look the same, so Dan is proposed here too; saying no records a negative example.
  const danRow = page.getByTestId("proposal").filter({ hasText: "Uncle Dan" });
  await expect.poll(async () => { await page.reload(); return danRow.count(); }, { timeout: 30_000, intervals: [1500] }).toBe(1);
  const danRejected = async () => (await withDb((c) => c.query('SELECT count(*)::int AS n FROM "Face" f JOIN "Person" p ON p.id = f."proposedPersonId" WHERE p.name = $1 AND f.status = $2', ["Uncle Dan", "REJECTED"]))).rows[0].n === 1;
  await clickUntil(page, () => danRow.getByRole("button", { name: "No" }), danRejected);
  await page.reload();
  await expect(page.getByTestId("proposal")).toHaveCount(0);

  // Open a photo with no pet tag yet in the lightbox, wherever it was filed (a trip by date, or the unassigned page).
  const target = await withDb((c) => c.query(`SELECT p.id, t.slug FROM "Photo" p LEFT JOIN "Trip" t ON t.id = p."tripId" WHERE p.status = 'READY' AND p.kind = 'PHOTO' AND NOT EXISTS (SELECT 1 FROM "Face" f WHERE f."photoId" = p.id AND f.confidence = 0) ORDER BY p."createdAt" DESC LIMIT 1`));
  await page.goto(target.rows[0].slug ? `/trips/${target.rows[0].slug}/photos` : "/photos");
  await page.locator(`button:has(img[src*='/api/photos/${target.rows[0].id}/'])`).first().click();
  const dialog = page.getByRole("dialog", { name: "Photo viewer" });
  await dialog.getByRole("button", { name: "Tag a pet" }).click();
  await dialog.getByLabel("Pet").selectOption({ label: "Biscuit" });
  await dialog.getByRole("button", { name: "Tag", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Tag a pet" })).toBeVisible();
  await page.keyboard.press("Escape");
  const tags = await withDb((c) => c.query('SELECT count(*)::int AS n FROM "Face" f JOIN "Person" p ON p.id = f."personId" WHERE p.name = $1 AND f.status = $2', ["Biscuit", "CONFIRMED"]));
  expect(tags.rows[0].n).toBe(2);
  await page.goto("/search?q=Biscuit");
  await expect(page.getByRole("status")).toContainText(/2 results/);
});

test("the similarity graph and the similar-photos strip are members-only and show look-alike items", async ({ page, context, request }) => {
  // Two uploads of the same image (from the people test) share an embedding, so they are neighbours at score 1.
  const anon = await request.get("/api/graph");
  expect(anon.status()).toBe(401);
  await signIn(context, ADMIN);
  await expect.poll(async () => (await withDb((c) => c.query('SELECT count(*)::int AS n FROM "MediaSimilarity"'))).rows[0].n, { timeout: 30_000 }).toBeGreaterThan(0);
  const pair = await withDb((c) => c.query('SELECT "photoAId" FROM "MediaSimilarity" ORDER BY score DESC LIMIT 1'));
  await page.goto(`/photos/${pair.rows[0].photoAId}`);
  await expect(page.getByTestId("similar-strip").locator("img").first()).toBeVisible();
  await page.goto("/graph");
  await expect(page.getByRole("status")).toContainText(/\d+ items · [1-9]\d* links/);
  await expect(page.getByTestId("graph-canvas").locator("canvas").first()).toBeVisible();

  // Choosing a scope actually narrows it. The picker is one <select>, so it sends the kind and the value together
  // under one name, and the page used to read only the plain spelling — so whatever was chosen, nothing changed.
  await page.getByLabel("Scope").selectOption("trip=acadia");
  await page.getByRole("button", { name: "Show" }).click();
  await expect(page.getByRole("status")).toContainText(/\d+ items/);
  const onTrip = (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = 'acadia' AND p."embeddedAt" IS NOT NULL AND p.status = 'READY' AND p."trashedAt" IS NULL`))).rows[0].n;
  expect(Number((await page.getByRole("status").textContent())!.match(/(\d+) items/)![1])).toBe(onTrip);
  // Pages carry a per-request nonce policy; the API keeps the frame-only one.
  const res = await request.get("/graph");
  expect(res.headers()["content-security-policy"]).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
});

test("a trip and a collection each draw their own photographs by what they look like", async ({ browser, context, page }) => {
  // The album-wide graph is one page with a scope picker; a family looking for the four near-identical shots of the
  // same puddle is looking inside one trip, so each trip and collection draws its own.
  //
  // Asked for as a browser asks, because the trip's frame is already on its way out by the time the page decides
  // there is nobody signed in: the response is a perfectly good 200 carrying a redirect the browser then makes,
  // and the graph is never in it.
  const anon = await browser.newContext();
  const anonPage = await anon.newPage();
  await anonPage.goto("/trips/acadia/graph");
  await expect(anonPage).toHaveURL(/\/auth\/signin/);
  await expect(anonPage.getByTestId("graph-canvas")).toHaveCount(0);
  await anon.close();

  await signIn(context, ADMIN);
  await expect.poll(async () => (await withDb((c) => c.query('SELECT count(*)::int AS n FROM "MediaSimilarity"'))).rows[0].n, { timeout: 30_000 }).toBeGreaterThan(0);

  await page.goto("/trips/acadia");
  // Scoped to the trip's own tabs: "Graph" is also the album-wide one up in the site's nav.
  await page.getByTestId("trip-tabs").getByRole("link", { name: "Look-alikes", exact: true }).click();
  await expect(page).toHaveURL(/\/trips\/acadia\/graph$/);
  await expect(page.getByRole("status")).toContainText(/\d+ items/);
  await expect(page.getByTestId("graph-canvas").locator("canvas").first()).toBeVisible();
  // Only this trip's photographs: the album-wide graph is wider, and the point of this page is that it is not.
  const here = Number((await page.getByRole("status").textContent())!.match(/(\d+) items/)![1]);
  const onTrip = (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = 'acadia' AND p."embeddedAt" IS NOT NULL AND p.status = 'READY' AND p."trashedAt" IS NULL`))).rows[0].n;
  expect(here).toBe(onTrip);

  // Wait for the collection to actually hold something the album has looked at, so a slow embedding reads as slow
  // rather than as the page being wrong.
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "CollectionItem" ci JOIN "Collection" c ON c.id = ci."collectionId" JOIN "Photo" p ON p.id = ci."photoId" WHERE c.slug = 'best-of-2025' AND p."embeddedAt" IS NOT NULL AND p.status = 'READY' AND p."trashedAt" IS NULL`))).rows[0].n, { timeout: 30_000, intervals: [500] })
    .toBeGreaterThan(1);
  await page.goto("/collections/best-of-2025");
  await page.getByTestId("trip-tabs").getByRole("link", { name: "Look-alikes", exact: true }).click();
  await expect(page).toHaveURL(/\/collections\/best-of-2025\/graph$/);
  await expect(page.getByTestId("graph-canvas").locator("canvas").first()).toBeVisible();
});

test("a Google Takeout archive in the inbox imports with dates, places, notes and a private album, then can be deleted", async ({ context, page }) => {
  // Two imports, each waited on for up to a minute, plus a minute and a half for the pipeline: well past the
  // config's 60 s, so the test is given room for the waits it actually makes.
  test.setTimeout(6 * 60_000);
  const inbox = process.env.E2E_INBOX_DIR ?? "/tmp/photoalbum-e2e-inbox";
  const { copyFileSync, existsSync } = await import("node:fs");
  copyFileSync(fixture("takeout.zip"), path.join(inbox, "takeout-e2e.zip"));
  await signIn(context, ADMIN);
  await page.goto("/admin");
  const row = () => page.getByTestId("takeout-archive-row").filter({ hasText: "takeout-e2e.zip" });
  const runs = async () => (await withDb((c) => c.query('SELECT count(*)::int AS n FROM "TakeoutImport" WHERE "archiveName" = $1', ["takeout-e2e.zip"]))).rows[0].n as number;
  await clickUntil(page, () => row().getByRole("button", { name: "Import" }), async () => (await runs()) >= 1);
  await expect.poll(async () => (await withDb((c) => c.query('SELECT status FROM "TakeoutImport" WHERE "archiveName" = $1', ["takeout-e2e.zip"]))).rows[0]?.status, { timeout: 60_000 }).toBe("ENDED");
  const run = await withDb((c) => c.query('SELECT imported, skipped, "collectionsCreated" FROM "TakeoutImport" WHERE "archiveName" = $1', ["takeout-e2e.zip"]));
  expect(run.rows[0]).toMatchObject({ imported: 4, skipped: 1, collectionsCreated: 1 });
  // Every imported item goes through the normal pipeline and keeps its sidecar date and place.
  await expect.poll(async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Photo" WHERE "sourceKind" = 'TAKEOUT' AND status = 'READY'`))).rows[0].n, { timeout: 90_000 }).toBe(4);
  const gps = await withDb((c) => c.query(`SELECT "takenAtSource", "gpsSource", lat, context, "contentHash" FROM "Photo" WHERE "originalName" = 'photo-with-gps.jpg' AND "sourceKind" = 'TAKEOUT'`));
  expect(gps.rows[0]).toMatchObject({ takenAtSource: "SIDECAR", gpsSource: "EXIF", context: "Otter Cliff from the Ocean Path" });
  expect(gps.rows[0].contentHash).toHaveLength(64);
  // Transcoding a clip keeps the date Google recorded for it rather than falling back to the file's own.
  const clip = await withDb((c) => c.query(`SELECT "takenAtSource" FROM "Photo" WHERE "originalName" = 'clip.mp4' AND "sourceKind" = 'TAKEOUT'`));
  expect(clip.rows[0].takenAtSource).toBe("SIDECAR");
  const album = await withDb((c) => c.query(`SELECT visibility, "shareToken" FROM "Collection" WHERE title = 'Lake House'`));
  expect(album.rows[0]).toEqual({ visibility: "PRIVATE", shareToken: null });
  await page.reload();
  await expect(page.getByTestId("takeout-import").first()).toHaveAttribute("data-status", "ENDED");
  await expect(page.getByTestId("takeout-import").first()).toContainText("4 imported");

  // A phone upload loses its position to Android on the way out; a second run of the same export gives it back.
  await withDb((c) => c.query(`UPDATE "Photo" SET lat = NULL, lng = NULL, "gpsSource" = NULL WHERE "originalName" = 'photo-with-gps.jpg'`));
  await clickUntil(page, () => row().getByRole("button", { name: "Import" }), async () => (await runs()) >= 2);
  await expect.poll(async () => (await withDb((c) => c.query('SELECT count(*)::int AS n FROM "TakeoutImport" WHERE status = $1', ["ENDED"]))).rows[0].n, { timeout: 60_000 }).toBe(2);
  const repaired = await withDb((c) => c.query(`SELECT lat, lng, "gpsSource" FROM "Photo" WHERE "originalName" = 'photo-with-gps.jpg' AND "sourceKind" = 'TAKEOUT'`));
  expect(repaired.rows[0]).toEqual({ lat: 44.3186, lng: -68.1917, gpsSource: "SIDECAR" });
  await page.reload();
  await expect(page.getByTestId("takeout-import").first()).toContainText("1 repaired");
  await expect(page.getByTestId("takeout-import").first()).toContainText("0 imported");
  // Every click (clickUntil may need more than one) asks "Delete … from the inbox?"; say yes to each.
  const accept = (d: Dialog) => void d.accept();
  page.on("dialog", accept);
  await clickUntil(page, () => row().getByRole("button", { name: "Delete" }), async () => !existsSync(path.join(inbox, "takeout-e2e.zip")));
  page.off("dialog", accept);
  await page.reload();
  await expect(row()).toHaveCount(0);
});

test("a member connects Google Photos, picks items on Google's page, gets them on the review screen, and can disconnect", async ({ context, page }) => {
  // Two minutes for the copies to land, then a second pick and a disconnect: more than the config's 60 s.
  test.setTimeout(5 * 60_000);
  await signIn(context, ADMIN);
  await page.goto("/upload");
  await page.getByRole("link", { name: "Connect Google Photos" }).click();
  await page.waitForURL("**/upload?google=connected");
  const picker = page.getByTestId("google-picker");
  await expect(picker.getByRole("button", { name: "Pick from Google Photos" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  // The one press opens Google's page in a tab of its own. Waiting for that tab, rather than pressing "Open Google
  // Photos again" after it, avoids a race: the stand-in page picks on sight, so the link can be gone before the click.
  const [popup] = await Promise.all([context.waitForEvent("page"), picker.getByRole("button", { name: "Pick from Google Photos" }).click()]);
  await expect(popup.getByText("Mock Google Photos picker")).toBeVisible();
  await popup.close();
  // The "Copying 3 items" line can be skipped entirely when the copies are quick (the picker moves on to the review
  // page in the same tick it would show it), so wait for where it ends up instead.
  await page.waitForURL(/\/review\?ids=.*google=1/, { timeout: 120_000 });
  await expect(page.getByRole("heading", { name: "Review what you picked" })).toBeVisible();
  await expect(page.getByText("Add places here, or file these to a trip")).toBeVisible();
  const rows = await withDb((c) => c.query(`SELECT "sourceId", status, kind, "originalName" FROM "Photo" WHERE "sourceKind" = 'GOOGLE_PICKER' ORDER BY "sourceId"`));
  expect(rows.rows).toEqual([
    { sourceId: "gp-item-1", status: "READY", kind: "PHOTO", originalName: "photo-with-gps.jpg" },
    { sourceId: "gp-item-2", status: "READY", kind: "PHOTO", originalName: "IMG_2001.jpg" },
    { sourceId: "gp-item-3", status: "READY", kind: "VIDEO", originalName: "clip.mp4" },
  ]);
  // Picking the same items again imports nothing.
  await page.goto("/upload");
  await page.waitForLoadState("networkidle");
  const [popup2] = await Promise.all([context.waitForEvent("page"), picker.getByRole("button", { name: "Pick from Google Photos" }).click()]);
  await expect(popup2.getByText("Mock Google Photos picker")).toBeVisible();
  await popup2.close();
  await expect(picker.getByRole("alert")).toContainText("already in the album", { timeout: 30_000 });
  expect((await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Photo" WHERE "sourceKind" = 'GOOGLE_PICKER'`))).rows[0].n).toBe(3);
  // The connection is one encrypted token, gone on disconnect.
  const stored = await withDb((c) => c.query('SELECT "encryptedRefreshToken" FROM "GoogleAccount"'));
  expect(stored.rows[0].encryptedRefreshToken).toMatch(/^v1\./);
  expect(stored.rows[0].encryptedRefreshToken).not.toContain("mock-refresh");
  const accounts = async () => (await withDb((c) => c.query('SELECT count(*)::int AS n FROM "GoogleAccount"'))).rows[0].n as number;
  await clickUntil(page, () => picker.getByRole("button", { name: "Disconnect Google" }), async () => (await accounts()) === 0);
  await page.reload();
  await expect(picker.getByRole("link", { name: "Connect Google Photos" })).toBeVisible();
});

test("a pet tagged on a spotted animal is proposed on the next look-alike and confirmed from the review screen", async ({ context, page }) => {
  // Several 30 s waits on the sidecar and the review screen add up past the config's 60 s.
  test.slow();
  await signIn(context, ADMIN);
  const pets = (await withDb((c) => c.query(`SELECT count(*)::int AS n, (count(*) FILTER (WHERE status = 'CONFIRMED'))::int AS confirmed FROM "AnimalDetection"`))).rows[0];
  await page.goto("/admin");
  await expect(page.getByTestId("pet-gates")).toHaveText(`Pet spotting (animals, not faces; no opt-in needed): on, ${pets.n} sighting${pets.n === 1 ? "" : "s"} kept, ${pets.confirmed} confirmed.`);
  await page.goto("/people");
  const petForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Add pet" }) });
  await petForm.locator("#pet-name").fill("Rex");
  await petForm.locator("#pet-species").selectOption("DOG");
  await petForm.locator("#pet-descriptors").fill("black lab");
  await petForm.getByRole("button", { name: "Add pet" }).click();
  await expect(page.getByRole("link", { name: /Rex/ })).toBeVisible();
  // First sighting: upload, wait for the sidecar to spot the animal, tag Rex by hand from the lightbox.
  await page.goto("/upload");
  await chooseFile(page, "clip-poster.jpg");
  await expect(page.locator("img[src*='/api/photos/']")).toBeVisible({ timeout: 30_000 });
  const first = await withDb((c) => c.query(`SELECT p.id, t.slug FROM "Photo" p LEFT JOIN "Trip" t ON t.id = p."tripId" WHERE p."originalName" = 'clip-poster.jpg' ORDER BY p."createdAt" DESC LIMIT 1`));
  await expect.poll(async () => (await withDb((c) => c.query('SELECT count(*)::int AS n FROM "AnimalDetection" WHERE "photoId" = $1', [first.rows[0].id]))).rows[0].n, { timeout: 30_000 }).toBe(1);
  await page.goto(first.rows[0].slug ? `/trips/${first.rows[0].slug}/photos` : "/photos");
  await page.locator(`button:has(img[src*='/api/photos/${first.rows[0].id}/'])`).first().click();
  const dialog = page.getByRole("dialog", { name: "Photo viewer" });
  await dialog.getByRole("button", { name: "Tag a pet" }).click();
  await dialog.getByLabel("Pet").selectOption({ label: "Rex" });
  await dialog.getByRole("button", { name: "Tag", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Tag a pet" })).toBeVisible();
  // The viewer's side panel: date, an Edit link for members, and a date that can be changed and put back.
  const info = dialog.getByTestId("lightbox-info");
  await expect(info.getByTestId("lightbox-edit")).toHaveAttribute("href", `/photos/${first.rows[0].id}`);
  await expect(info.getByText(`Uploaded by ${ADMIN_LABEL}`)).toBeVisible();
  // Full size opens the photo; Download and Download original save it (the viewer offers all three).
  await expect(dialog.getByRole("link", { name: "Full size" })).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Full size" })).toHaveAttribute("href", new RegExp(`^/api/photos/${first.rows[0].id}/original\\?v=\\d+$`));
  await expect(dialog.getByRole("link", { name: "Download", exact: true })).toHaveAttribute("href", new RegExp(`^/api/photos/${first.rows[0].id}/original\\?v=\\d+&download=1$`));
  await expect(dialog.getByRole("link", { name: "Download original" })).toHaveAttribute("href", new RegExp(`^/api/photos/${first.rows[0].id}/original\\?v=\\d+&file=1&download=1$`));
  await info.getByRole("button", { name: "Change date" }).click();
  await info.getByLabel("Date taken").fill("2019-07-04T10:30");
  await info.getByRole("button", { name: "Save date" }).click();
  await expect(info.getByText(`set by ${ADMIN_LABEL}`)).toBeVisible();
  const manual = await withDb((c) => c.query('SELECT "takenAtSource", "takenAt" FROM "Photo" WHERE id = $1', [first.rows[0].id]));
  expect(manual.rows[0].takenAtSource).toBe("MANUAL");
  expect(new Date(manual.rows[0].takenAt).getUTCFullYear()).toBe(2019);
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "AnimalDetection" a JOIN "Person" p ON p.id = a."personId" WHERE p.name = 'Rex' AND a.status = 'CONFIRMED'`))).rows[0].n).toBe(1);
  // Same bytes again: the mock sidecar returns the same crop embedding, so Rex is proposed.
  await page.goto("/upload");
  await chooseFile(page, "clip-poster.jpg");
  await expect(page.locator("img[src*='/api/photos/']")).toBeVisible({ timeout: 30_000 });
  const ids = await page.getByRole("link", { name: /Add notes and file/ }).getAttribute("href");
  await page.goto(ids!);
  const rexRow = page.getByTestId("proposal").filter({ hasText: "Rex" });
  await expect.poll(async () => { await page.reload(); return rexRow.count(); }, { timeout: 30_000, intervals: [1500] }).toBe(1);
  await expect(rexRow).toContainText("a dog spotted in");
  const rexConfirmed = async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Face" f JOIN "Person" p ON p.id = f."personId" WHERE p.name = 'Rex' AND f.status = 'CONFIRMED'`))).rows[0].n === 2;
  await clickUntil(page, () => rexRow.getByRole("button", { name: /Yes, that's Rex/ }), rexConfirmed);
  const rex = await withDb((c) => c.query(`SELECT id FROM "Person" WHERE name = 'Rex'`));
  await page.goto(`/people/${rex.rows[0].id}`);
  await expect(page.getByText(/black lab · 2 photos/)).toBeVisible();
});

test("the uploader crops and color-corrects a photo, and the original stays untouched", async ({ context, page }) => {
  await signIn(context, ADMIN);
  await page.goto("/upload");
  await chooseFile(page, "photo-with-gps.jpg");
  await expect(page.getByTestId("upload-progress")).toHaveText("All 1 uploaded.", { timeout: 30_000 });
  const row = await withDb((c) => c.query(`SELECT id, renditions FROM "Photo" WHERE "originalName" = 'photo-with-gps.jpg' ORDER BY "createdAt" DESC LIMIT 1`));
  const id = row.rows[0].id as string;
  const before = row.rows[0].renditions as { medium: { w: number; h: number } };

  await page.goto(`/photos/${id}`);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Crop and color" }).click();
  await expect(page.getByTestId("photo-editor")).toBeVisible();
  await page.getByLabel("Warmth").fill("40");
  await page.getByRole("button", { name: "Turn right" }).click();
  // Auto levels is measured from the picture on screen rather than promised: this fixture is one flat colour, so
  // the editor says plainly that there is nothing to stretch instead of claiming the toggle will do something.
  // The preview really shows the picture: a broken load here would leave every slider working on nothing.
  await expect.poll(async () => page.getByAltText("The photo as it will look").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  const matrix = page.locator("filter feColorMatrix").first();
  const plain = await matrix.getAttribute("values");
  await page.getByRole("button", { name: "Auto levels" }).click();
  await expect(page.getByText(/nothing here for auto levels to stretch/)).toBeVisible();
  expect(await matrix.getAttribute("values")).toBe(plain);
  // The colour sliders do move the filter the picture is drawn through, which is the preview doing its job.
  await page.getByLabel("Contrast").fill("1.4");
  await expect.poll(async () => matrix.getAttribute("values")).not.toBe(plain);
  await page.getByRole("button", { name: "Auto levels" }).click(); // leave it off for what follows
  await page.getByLabel("Contrast").fill("1");
  await page.getByRole("button", { name: "Save edits" }).click();

  // The instructions are stored at once; the renditions are then made again from the original in the background,
  // which is what turns the picture, so wait for that rather than for the row.
  await expect
    .poll(async () => {
      const r = (await withDb((c) => c.query('SELECT edits, renditions FROM "Photo" WHERE id = $1', [id]))).rows[0];
      return { edits: r.edits, full: Boolean(r.renditions?.full) };
    }, { timeout: 60_000, intervals: [1500] })
    .toMatchObject({ edits: { rotate: 90, warmth: 40 }, full: true });
  const after = (await withDb((c) => c.query('SELECT renditions, width, height FROM "Photo" WHERE id = $1', [id]))).rows[0];
  expect(after.renditions.medium.w).toBe(before.medium.h);

  // Reopening the editor starts from the picture without its edits, so they are not applied a second time.
  const sourceCopy = await page.request.get(`/api/photos/${id}/source`);
  expect(sourceCopy.ok()).toBe(true);

  // The page says so and offers the file as it was uploaded, which still opens.
  await page.reload();
  await expect(page.getByTestId("edited-note")).toContainText("see the original");
  const original = await page.request.get(`/api/photos/${id}/original`);
  expect(original.ok()).toBe(true);
  expect(original.headers()["content-type"]).toContain("image/jpeg");
  // Uploaded bytes opened on their own run nothing, and are never sniffed as anything but what they say.
  expect(original.headers()["content-security-policy"]).toContain("sandbox");
  expect(original.headers()["content-security-policy"]).not.toContain("youtube");
  expect(original.headers()["x-content-type-options"]).toBe("nosniff");
  const edited = await page.request.get(`/api/photos/${id}/edited`);
  expect(edited.ok()).toBe(true);
  expect(edited.headers()["content-type"]).toContain("image/webp");

  // Reverting forgets the instructions and puts the picture back the way round it was.
  await page.getByRole("button", { name: "Edit again" }).click();
  await page.getByRole("button", { name: "Back to the original" }).click();
  await expect
    .poll(async () => {
      const r = (await withDb((c) => c.query('SELECT edits, renditions FROM "Photo" WHERE id = $1', [id]))).rows[0];
      return { edits: r.edits, width: r.renditions?.medium?.w };
    }, { timeout: 60_000, intervals: [1500] })
    .toEqual({ edits: null, width: before.medium.w });
  const reverted = (await withDb((c) => c.query('SELECT renditions FROM "Photo" WHERE id = $1', [id]))).rows[0];
  expect(reverted.renditions.full).toBeUndefined();
});

test("a favorite leads the list, and a tile says what it is on hover", async ({ context, page }) => {
  await signIn(context, ADMIN);
  await page.goto("/trips/acadia/photos");
  const tiles = page.locator("ul li.tile-lazy");
  await expect(tiles.first()).toBeVisible();
  // Which photo a tile shows, not which URL: the version on the end of the URL changes whenever anything touches
  // the item, including a background job finishing from an earlier test.
  const photoOf = async (tile: Locator) => (await tile.locator("img").getAttribute("src"))?.match(/\/api\/photos\/([^/]+)\//)?.[1] ?? null;
  const before = await photoOf(tiles.first());
  const count = await tiles.count();
  expect(count).toBeGreaterThan(1);

  // Mark the last one: it should move to the front, because a member's own favourites lead.
  const last = tiles.nth(count - 1);
  const lastPhoto = await photoOf(last);
  expect(lastPhoto).not.toBe(before);
  await last.getByTestId("favorite-photo").click();
  await expect
    .poll(async () => {
      await page.reload();
      return photoOf(page.locator("ul li.tile-lazy").first());
    }, { timeout: 20_000, intervals: [1000] })
    .toBe(lastPhoto);
  // The heart shows it is mine, and how many of us have marked it.
  await expect(page.locator("ul li.tile-lazy").first().getByTestId("favorite-photo")).toHaveAttribute("aria-pressed", "true");

  // What a tile says without opening it: the caption, and when and where.
  const hover = page.locator("ul li.tile-lazy").first().getByTestId("tile-hover");
  await expect(hover).toContainText(/Aug|Sep|\d{4}/);

  // Trips are ordered the same way.
  await page.goto("/");
  // Not the "New trip" button, which is also a link starting /trips/.
  const cards = page.locator("a[href^='/trips/']:not([href='/trips/new'])");
  await expect(cards.first()).toBeVisible();
  // Read which card it is before marking it: the mark re-orders the grid, so asking afterwards asks about a
  // different card.
  const lastHeart = page.getByTestId("favorite-trip").last();
  // The heart sits beside the card's link, not inside it: the card's link is its title's.
  const favourited = await lastHeart.locator("xpath=ancestor::div[.//h3/a][1]//h3/a").getAttribute("href");
  await lastHeart.click();
  await expect
    .poll(async () => {
      await page.reload();
      return page.locator("a[href^='/trips/']:not([href='/trips/new'])").first().getAttribute("href");
    }, { timeout: 20_000, intervals: [1000] })
    .toBe(favourited);
});

test("a photograph is favorited while looking at it, and turns up under Favorites for the album, the trip and the collection", async ({ browser, context, page }) => {
  await signIn(context, ADMIN);
  // One the admin has not marked yet, so the test proves its own heart rather than finding an earlier one.
  const pick = await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" JOIN "User" u ON u.email = $1 WHERE t.slug = 'acadia' AND p.kind = 'PHOTO' AND p.status = 'READY' AND p."trashedAt" IS NULL AND NOT EXISTS (SELECT 1 FROM "PhotoFavorite" f WHERE f."photoId" = p.id AND f."userId" = u.id) ORDER BY p.id LIMIT 1`, [ADMIN]));
  const id = pick.rows[0].id as string;
  const tileOf = (pg: Page) => pg.locator(`li.tile-lazy:has(img[src*='/api/photos/${id}/'])`);

  // Open it big, and mark it from there — the heart is the first thing in the panel beside the picture.
  await page.goto("/trips/acadia/photos");
  await tileOf(page).locator("img").first().click();
  const heart = page.getByTestId("lightbox-info").getByTestId("favorite-photo");
  await expect(heart).toHaveAttribute("aria-pressed", "false");
  await expect(heart).toContainText("Add to favorites");
  await heart.click();
  await expect(heart).toHaveAttribute("aria-pressed", "true");
  await expect(heart).toContainText("Favorite");
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "PhotoFavorite" f JOIN "User" u ON u.id = f."userId" WHERE f."photoId" = $1 AND u.email = $2`, [id, ADMIN]))).rows[0].n)
    .toBe(1);
  await page.keyboard.press("Escape");
  // The grid's own heart for it follows the one pressed in the lightbox (#111).
  await expect(tileOf(page).getByTestId("favorite-photo")).toHaveAttribute("aria-pressed", "true");

  // The trip's own Favourites tab, mine and everyone's.
  await page.goto("/trips/acadia");
  await page.getByTestId("trip-tabs").getByRole("link", { name: "Favorites" }).click();
  await expect(page).toHaveURL(/\/trips\/acadia\/favorites$/);
  await expect(tileOf(page)).toBeVisible();
  await page.getByTestId("favorites-family").click();
  await expect(page).toHaveURL(/who=family/);
  await expect(tileOf(page)).toBeVisible();

  // The whole album's, from the menu.
  await page.goto("/");
  await page.getByRole("link", { name: "Favorites" }).first().click();
  await expect(page).toHaveURL(/\/favorites$/);
  await expect(tileOf(page)).toBeVisible();

  // A collection's, which only shows what is in it: put the photograph in one, and it is there too.
  const col = await withDb((c) => c.query(`SELECT id, slug FROM "Collection" ORDER BY "createdAt" LIMIT 1`));
  // Already in it is fine too; only a row this test added is taken out again at the end.
  await withDb((c) => c.query(`INSERT INTO "CollectionItem" (id, "collectionId", "photoId", "position", "addedById", "createdAt") VALUES (md5(random()::text), $1, $2, 9999, (SELECT id FROM "User" WHERE email = $3), now()) ON CONFLICT DO NOTHING`, [col.rows[0].id, id, ADMIN]));
  await page.goto(`/collections/${col.rows[0].slug}/favorites`);
  await expect(tileOf(page)).toBeVisible();

  // Somebody without an account has no favourites, and is not shown anybody else's.
  const anon = await browser.newContext();
  const stranger = await anon.newPage();
  const res = await stranger.goto("/trips/acadia/favorites");
  expect([200, 404]).toContain(res?.status());
  await expect(tileOf(stranger)).toHaveCount(0);
  await anon.close();

  // Let it go again from the favourites page itself, and leave the album as it was found.
  await page.goto("/trips/acadia/favorites");
  await tileOf(page).getByTestId("favorite-photo").click();
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "PhotoFavorite" f JOIN "User" u ON u.id = f."userId" WHERE f."photoId" = $1 AND u.email = $2`, [id, ADMIN]))).rows[0].n)
    .toBe(0);
  await withDb((c) => c.query(`DELETE FROM "CollectionItem" WHERE "collectionId" = $1 AND "photoId" = $2 AND "position" = 9999`, [col.rows[0].id, id]));

  // And from the timeline, where most photographs are actually looked at: the same heart on the same tile.
  await page.goto("/trips/acadia");
  const onTimeline = tileOf(page).getByTestId("favorite-photo");
  await expect(onTimeline).toHaveAttribute("aria-pressed", "false");
  await onTimeline.click();
  await expect(onTimeline).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "PhotoFavorite" f JOIN "User" u ON u.id = f."userId" WHERE f."photoId" = $1 AND u.email = $2`, [id, ADMIN]))).rows[0].n)
    .toBe(1);
  // The old British address still lands on the page it moved to.
  await page.goto("/trips/acadia/favourites");
  await expect(page).toHaveURL(/\/trips\/acadia\/favorites$/);
  await expect(tileOf(page)).toBeVisible();
  await withDb((c) => c.query(`DELETE FROM "PhotoFavorite" f USING "User" u WHERE u.id = f."userId" AND f."photoId" = $1 AND u.email = $2`, [id, ADMIN]));
});

test("the date troubleshooter shows every witness and lets one be taken", async ({ context, page }) => {
  await signIn(context, ADMIN);
  // An uploaded photo with a file of its own: one imported through Google's picker has no file to read a modified
  // time from, so the only reading it carries is the one it already has and there would be nothing to take.
  const scan = await withDb((c) => c.query(`SELECT id FROM "Photo" WHERE kind = 'PHOTO' AND "sourceKind" = 'UPLOAD' AND "takenAtSource" IN ('FILE_MTIME','UPLOAD_TIME') ORDER BY "createdAt" LIMIT 1`));
  const row = scan.rows[0] ?? (await withDb((c) => c.query(`SELECT id FROM "Photo" WHERE kind = 'PHOTO' AND "sourceKind" = 'UPLOAD' ORDER BY "createdAt" LIMIT 1`))).rows[0];
  await page.goto(`/photos/${row.id}`);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Where did this date come from?" }).click();
  const report = page.getByTestId("date-report");
  await expect(report).toBeVisible();
  await expect(report).toContainText("The camera (EXIF DateTimeOriginal)");
  await expect(report).toContainText("The file's modified time");
  await expect(report).toContainText("When it was uploaded");
  // Taking a reading records it as set by hand.
  await report.getByRole("button", { name: "Use this" }).first().click();
  await expect
    .poll(async () => (await withDb((c) => c.query('SELECT "takenAtSource" FROM "Photo" WHERE id = $1', [row.id]))).rows[0].takenAtSource, { timeout: 20_000 })
    .toBe("MANUAL");
});

test("a day of wrong dates is corrected in one go from the timeline, which says which year it is", async ({ context, page }) => {
  await signIn(context, ADMIN);
  await page.goto("/trips/acadia");
  // A family album spans decades: the day heading names the year, not just the weekday and month.
  await expect(page.locator("h2").first()).toContainText(/\d{4}/);

  const tripPhotos = async () =>
    (await withDb((c) => c.query(`SELECT id, "takenAt" FROM "Photo" WHERE "tripId" = (SELECT id FROM "Trip" WHERE slug = 'acadia') AND "takenAt" IS NOT NULL ORDER BY id`))).rows as { id: string; takenAt: Date }[];
  const before = await tripPhotos();
  expect(before.length).toBeGreaterThan(0);

  const shiftDay = async (minutes: number) => {
    await page.getByTestId("day-select").first().click();
    await page.getByRole("button", { name: "Fix dates…" }).click();
    await page.getByLabel("Shift them by the same amount").check();
    await page.getByLabel("Minutes").fill(String(minutes));
    const preview = page.getByTestId("bulk-date-preview");
    await expect(preview).toContainText("→");
    await page.getByRole("button", { name: "Correct these dates" }).click();
  };

  await shiftDay(2);
  // At least the photos under that heading moved by exactly two minutes, and are now dated by hand.
  await expect
    .poll(async () => {
      const now = await tripPhotos();
      return now.filter((p, i) => new Date(p.takenAt).getTime() - new Date(before[i].takenAt).getTime() === 120_000).length;
    }, { timeout: 20_000, intervals: [1000] })
    .toBeGreaterThan(0);
  const moved = (await tripPhotos()).filter((p, i) => new Date(p.takenAt).getTime() !== new Date(before[i].takenAt).getTime()).map((p) => p.id);
  const sources = await withDb((c) => c.query('SELECT DISTINCT "takenAtSource" FROM "Photo" WHERE id = ANY($1)', [moved]));
  expect(sources.rows.map((r: { takenAtSource: string }) => r.takenAtSource)).toEqual(["MANUAL"]);

  // And the same correction the other way puts them back.
  await page.goto("/trips/acadia");
  await shiftDay(-2);
  await expect
    .poll(async () => {
      const now = await tripPhotos();
      return now.every((p, i) => new Date(p.takenAt).getTime() === new Date(before[i].takenAt).getTime());
    }, { timeout: 20_000, intervals: [1000] })
    .toBe(true);
});

test("a family member moves an item to the trash with a reason, and an admin restores it or deletes it for good", async ({ browser, context, page }) => {
  await signIn(context, ADMIN);
  // A plain member, not an admin: trashing is something anyone in the family may do.
  const memberEmail = "e2e-member@example.com";
  await page.goto("/admin");
  await page.getByLabel("Email address").fill(memberEmail);
  await page.getByRole("button", { name: /Send invite|Invite/ }).click();
  await expect(page.getByText(`Invitation sent to ${memberEmail}`)).toBeVisible();
  const memberContext = await browser.newContext();
  await signIn(memberContext, memberEmail);
  const memberPage = await memberContext.newPage();

  // Two items on a public trip: one to trash, one to prove the rest of the album is untouched.
  await memberPage.goto("/upload");
  await chooseFile(memberPage, "photo-no-gps.jpg");
  await expect(memberPage.getByTestId("upload-progress")).toHaveText("All 1 uploaded.", { timeout: 30_000 });
  const fresh = await withDb((c) => c.query(`SELECT id FROM "Photo" WHERE "originalName" = 'photo-no-gps.jpg' ORDER BY "createdAt" DESC LIMIT 1`));
  const victim = fresh.rows[0].id as string;
  await withDb((c) => c.query(`UPDATE "Photo" SET caption = 'trashcandidate lobster', "searchVector" = to_tsvector('english', 'trashcandidate lobster'), "searchVectorMembers" = to_tsvector('english', 'trashcandidate lobster') WHERE id = $1`, [victim]));
  await memberPage.goto("/search?q=trashcandidate");
  await expect(memberPage.getByRole("status")).toContainText("1 result");

  // Cropping and colour are the uploader's or an admin's: the member sees the way in on their own upload, and not
  // on somebody else's, while the admin sees it on both.
  await memberPage.goto(`/photos/${victim}`);
  await memberPage.waitForLoadState("networkidle");
  await expect(memberPage.getByRole("button", { name: /Crop and color|Edit again/ })).toBeVisible();
  const adminsOwn = await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "User" u ON u.id = p."uploaderId" WHERE u.email = $1 AND p.kind = 'PHOTO' AND p.status = 'READY' LIMIT 1`, [ADMIN]));
  await memberPage.goto(`/photos/${adminsOwn.rows[0].id}`);
  await memberPage.waitForLoadState("networkidle");
  await expect(memberPage.getByRole("button", { name: /Crop and color|Edit again/ })).toHaveCount(0);
  await page.goto(`/photos/${victim}`);
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("button", { name: /Crop and color|Edit again/ })).toBeVisible();

  // The member says why, and it leaves the album everywhere at once.
  await memberPage.goto(`/photos/${victim}`);
  await memberPage.waitForLoadState("networkidle");
  await memberPage.getByRole("button", { name: "Move to trash" }).click();
  await memberPage.getByLabel("Why is it going to the trash?").selectOption("DUPLICATE");
  await memberPage.getByRole("button", { name: "Move to trash" }).click();
  await expect
    .poll(async () => (await withDb((c) => c.query('SELECT "trashedAt", "trashReason" FROM "Photo" WHERE id = $1', [victim]))).rows[0].trashReason, { timeout: 20_000 })
    .toBe("DUPLICATE");
  await memberPage.goto("/search?q=trashcandidate");
  await expect(memberPage.getByRole("status")).toContainText("Nothing matches");

  // Not even a public trip or a share link reaches its bytes now.
  const anon = await browser.newContext();
  const anonPage = await anon.newPage();
  const bytes = await anonPage.request.get(`/api/photos/${victim}/thumb`);
  expect(bytes.status()).toBe(401);
  await anon.close();

  // The admin sees why it went, and puts it back.
  await page.goto("/admin/trash");
  await expect(page.getByText("A duplicate of another item")).toBeVisible();
  await page.getByRole("checkbox", { name: /^Select / }).first().check();
  await page.getByRole("button", { name: "Restore" }).click();
  await expect(page.getByRole("status")).toContainText("1 item restored");
  await memberPage.goto("/search?q=trashcandidate");
  await expect(memberPage.getByRole("status")).toContainText("1 result");

  // Trashed again, an admin can delete it for good: the row goes and the page is gone.
  await memberPage.goto(`/photos/${victim}`);
  await memberPage.waitForLoadState("networkidle");
  await memberPage.getByRole("button", { name: "Move to trash" }).click();
  await memberPage.getByLabel("Why is it going to the trash?").selectOption("OTHER");
  await memberPage.getByLabel(/Anything to add/).fill("uploaded twice by mistake");
  await memberPage.getByRole("button", { name: "Move to trash" }).click();
  await expect
    .poll(async () => (await withDb((c) => c.query('SELECT "trashedAt" FROM "Photo" WHERE id = $1', [victim]))).rows[0]?.trashedAt !== null, { timeout: 20_000 })
    .toBe(true);
  await page.goto("/admin/trash");
  await expect(page.getByText("Something else — uploaded twice by mistake")).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("checkbox", { name: /^Select / }).first().check();
  await page.getByRole("button", { name: "Delete for good" }).click();
  await expect(page.getByRole("status")).toContainText("1 item deleted for good");
  const gone = await withDb((c) => c.query('SELECT id FROM "Photo" WHERE id = $1', [victim]));
  expect(gone.rows).toHaveLength(0);
  await memberContext.close();
});

test("an activity's cover is chosen by hand, and its shared link comes up with that photo", async ({ browser, context, page }) => {
  await signIn(context, ADMIN);
  const act = (await withDb((c) => c.query(`SELECT a.id, a."startTime", a."shareToken", a."coverPhotoId" FROM "Activity" a JOIN "Trip" t ON t.id = a."tripId" WHERE t.slug = 'acadia' AND a.title = 'Ocean Path loop' LIMIT 1`))).rows[0] as { id: string; startTime: Date; shareToken: string | null; coverPhotoId: string | null };
  const two = (await withDb((c) => c.query(`SELECT p.id, p."activityId", p."takenAt" FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = 'acadia' AND p.status = 'READY' AND p."trashedAt" IS NULL AND p.kind = 'PHOTO' ORDER BY p.id LIMIT 2`))).rows as { id: string; activityId: string | null; takenAt: Date | null }[];
  expect(two).toHaveLength(2);
  const [first, later] = two;
  // Two photographs on the walk, a minute apart: left alone, the link would come up with the first.
  const start = new Date(act.startTime).getTime();
  await withDb((c) => c.query(`UPDATE "Photo" SET "activityId" = $2, "takenAt" = $3 WHERE id = $1`, [first.id, act.id, new Date(start + 60_000)]));
  await withDb((c) => c.query(`UPDATE "Photo" SET "activityId" = $2, "takenAt" = $3 WHERE id = $1`, [later.id, act.id, new Date(start + 120_000)]));
  const anon = await browser.newContext();
  try {
    await page.goto(`/trips/acadia/activities/${act.id}`);
    await page.getByTestId("activity-cover-link").click();
    await expect(page).toHaveURL(new RegExp(`/activities/${act.id}/cover`));
    await page.getByTestId("cover-picker").locator(`li:has(img[src*='/api/photos/${later.id}/'])`).getByRole("button").click();
    await expect(page).toHaveURL(/chosen=1/);
    expect((await withDb((c) => c.query(`SELECT "coverPhotoId" FROM "Activity" WHERE id = $1`, [act.id]))).rows[0].coverPhotoId).toBe(later.id);

    // Shared, the link unfurls with the chosen one, not the first.
    await page.goto(`/trips/acadia/activities/${act.id}`);
    if (await page.getByTestId("activity-share-on").count()) await page.getByTestId("activity-share-on").click();
    await expect(page.getByTestId("activity-shared")).toBeVisible();
    const token = (await withDb((c) => c.query(`SELECT "shareToken" FROM "Activity" WHERE id = $1`, [act.id]))).rows[0].shareToken as string;
    const html = await (await anon.request.get(`/share/a/${token}`)).text();
    const og = [...html.matchAll(/<meta property="og:image" content="([^"]*)"/g)].map((m) => m[1]);
    expect(og.length).toBeGreaterThan(0);
    expect(og[0]).toContain(later.id);

    // A cover taken off the activity stops being its cover, and the link goes back to the first photograph.
    await withDb((c) => c.query(`UPDATE "Photo" SET "activityId" = NULL WHERE id = $1`, [later.id]));
    const after = await (await anon.request.get(`/share/a/${token}`)).text();
    expect([...after.matchAll(/<meta property="og:image" content="([^"]*)"/g)].map((m) => m[1])[0]).toContain(first.id);
  } finally {
    await anon.close();
    await withDb((c) => c.query(`UPDATE "Activity" SET "coverPhotoId" = $2, "shareToken" = $3 WHERE id = $1`, [act.id, act.coverPhotoId, act.shareToken]));
    for (const p of two) await withDb((c) => c.query(`UPDATE "Photo" SET "activityId" = $2, "takenAt" = $3 WHERE id = $1`, [p.id, p.activityId, p.takenAt]));
  }
});

test("an activity takes photos already in the album: everything from its hours in one press, or any picked out with the usual search", async ({ context, page }) => {
  test.setTimeout(120_000);
  await signIn(context, ADMIN);
  page.on("dialog", (d) => d.accept());
  const act = (await withDb((c) => c.query(`SELECT a.id, a."startTime", a."endTime", a."tripId" FROM "Activity" a JOIN "Trip" t ON t.id = a."tripId" WHERE t.slug = 'acadia' AND a.title = 'Ocean Path loop' LIMIT 1`))).rows[0] as { id: string; startTime: Date; endTime: Date; tripId: string };
  const mine = `FROM "Photo" p JOIN "User" u ON u.id = p."uploaderId" WHERE u.email = $1 AND p.status = 'READY' AND p."trashedAt" IS NULL AND p.kind = 'PHOTO'`;
  const two = (await withDb((c) => c.query(`SELECT p.id, p."tripId", p."activityId", p."takenAt", p.caption ${mine} AND (p."activityId" IS NULL OR p."activityId" <> $2) ORDER BY p.id LIMIT 2`, [ADMIN, act.id]))).rows as { id: string; tripId: string | null; activityId: string | null; takenAt: Date | null; caption: string | null }[];
  expect(two).toHaveLength(2);
  const [during, picked] = two;
  const middle = new Date((new Date(act.startTime).getTime() + new Date(act.endTime).getTime()) / 2);
  // One taken during the walk that is on no trip; one from another day, found by a word.
  await withDb((c) => c.query(`UPDATE "Photo" SET "tripId" = NULL, "activityId" = NULL, "takenAt" = $2 WHERE id = $1`, [during.id, middle]));
  await withDb((c) => c.query(`UPDATE "Photo" SET "tripId" = NULL, "activityId" = NULL, "takenAt" = '2019-05-01T12:00:00Z', caption = 'qqpickme lighthouse print' WHERE id = $1`, [picked.id]));
  const row = async (id: string) => (await withDb((c) => c.query(`SELECT "tripId", "activityId" FROM "Photo" WHERE id = $1`, [id]))).rows[0];

  try {
    await page.goto(`/trips/acadia/activities/${act.id}`);
    await page.getByTestId("activity-upload-open").click();
    const all = page.getByTestId("activity-window");
    await expect(all).toContainText(/Add all \d+ photos? taken during it/);
    await all.getByRole("button").click();
    await expect(page).toHaveURL(/added=\d+/);
    await expect(page.getByTestId("activity-added")).toContainText("added to this activity");
    expect(await row(during.id)).toEqual({ tripId: act.tripId, activityId: act.id });

    // Or picked out of the whole album, with the same questions as a trip's own picker.
    await page.getByTestId("activity-upload-open").click();
    await page.getByTestId("activity-upload-pick").click();
    await expect(page).toHaveURL(new RegExp(`/activities/${act.id}/add`));
    await page.getByTestId("add-photos").locator('input[name="q"]').fill("qqpickme");
    await page.getByTestId("add-photos").getByRole("button", { name: "Search" }).click();
    await expect(page).toHaveURL(/q=qqpickme/);
    const tile = page.locator(`li:has(img[src*='/api/photos/${picked.id}/'])`);
    await expect(tile).toBeVisible();
    await tile.locator("button").first().click();
    await page.getByTestId("picker-add").click();
    await expect(page).toHaveURL(new RegExp(`/activities/${act.id}\\?added=1`));
    expect(await row(picked.id)).toEqual({ tripId: act.tripId, activityId: act.id });
  } finally {
    // "Add all" and the picker file them by hand; put back exactly as it was, with nobody's choice left on them.
    for (const p of two) await withDb((c) => c.query(`UPDATE "Photo" SET "tripId" = $2, "activityId" = $3, "takenAt" = $4, caption = $5, "activitySetById" = NULL WHERE id = $1`, [p.id, p.tripId, p.activityId, p.takenAt, p.caption]));
  }
});

test("a trip takes every photo from its days that is on no trip, in one press", async ({ context, page }) => {
  await signIn(context, ADMIN);
  page.on("dialog", (d) => d.accept());
  const trip = (await withDb((c) => c.query(`SELECT id, "startDate" FROM "Trip" WHERE slug = 'acadia'`))).rows[0] as { id: string; startDate: Date };
  const p = (await withDb((c) => c.query(`SELECT p.id, p."tripId", p."activityId", p."takenAt", p."tzOffsetMin" FROM "Photo" p JOIN "User" u ON u.id = p."uploaderId" WHERE u.email = $1 AND p.status = 'READY' AND p."trashedAt" IS NULL ORDER BY p.id DESC LIMIT 1`, [ADMIN]))).rows[0];
  // Midday on the trip's first day, wherever in the world: on no trip yet.
  const noon = new Date(new Date(trip.startDate).getTime() + 16 * 3600_000);
  await withDb((c) => c.query(`UPDATE "Photo" SET "tripId" = NULL, "activityId" = NULL, "takenAt" = $2, "tzOffsetMin" = NULL WHERE id = $1`, [p.id, noon]));
  try {
    await page.goto("/trips/acadia/add");
    const all = page.getByTestId("trip-window");
    await expect(all).toContainText(/taken during the trip/);
    await all.getByRole("button").click();
    await expect(page).toHaveURL(/\/trips\/acadia\/photos\?added=\d+/);
    expect((await withDb((c) => c.query(`SELECT "tripId" FROM "Photo" WHERE id = $1`, [p.id]))).rows[0].tripId).toBe(trip.id);
  } finally {
    await withDb((c) => c.query(`UPDATE "Photo" SET "tripId" = $2, "activityId" = $3, "takenAt" = $4, "tzOffsetMin" = $5 WHERE id = $1`, [p.id, p.tripId, p.activityId, p.takenAt, p.tzOffsetMin]));
  }
});

test("photos can be uploaded straight into an activity, and stay there when its hours change", async ({ context, page }) => {
  await signIn(context, ADMIN);
  const act = await withDb((c) => c.query(`SELECT id, "startTime" FROM "Activity" WHERE title = 'Ocean Path loop' LIMIT 1`));
  const activityId = act.rows[0].id as string;
  await page.goto(`/trips/acadia/activities/${activityId}`);
  await page.getByTestId("activity-upload-open").click();
  // New ones from this device, rather than ones already in the album or everything from those hours.
  await page.getByTestId("activity-upload-device").click();
  await chooseFile(page, "photo-no-exif.jpg");
  await expect(page.getByTestId("activity-upload").locator("img[src*='/api/photos/']")).toBeVisible({ timeout: 30_000 });

  // It is on the activity because a member put it there, not because its date fell inside the walk.
  const newest = async () => (await withDb((c) => c.query('SELECT id, "activityId", "activitySetById", "tripId" FROM "Photo" WHERE "originalName" = $1 ORDER BY "createdAt" DESC LIMIT 1', ["photo-no-exif.jpg"]))).rows[0];
  await expect.poll(async () => (await newest())?.activityId, { timeout: 30_000, intervals: [1000] }).toBe(activityId);
  const row = await newest();
  expect(row.activitySetById).not.toBeNull();
  expect(row.tripId).not.toBeNull();

  await page.reload();
  await expect(page.getByRole("heading", { name: /photo/ })).toBeVisible();

  // Editing the activity re-files photos by time; one a member placed is not swept out again.
  await page.goto(`/trips/acadia/activities/${activityId}?edit=1`);
  await page.getByRole("button", { name: "Save" }).click();
  await page.waitForURL(`**/activities/${activityId}`);
  await expect
    .poll(async () => (await withDb((c) => c.query('SELECT "activityId" FROM "Photo" WHERE id = $1', [row.id]))).rows[0].activityId, { timeout: 20_000, intervals: [1000] })
    .toBe(activityId);
});

test("a panorama is recognized, kept long, and shown as a panorama rather than a sliver", async ({ browser, context, page }) => {
  await signIn(context, ADMIN);
  await page.goto("/upload");
  await chooseFile(page, "panorama.jpg");
  await expect(page.locator("img[src*='/api/photos/']").first()).toBeVisible({ timeout: 30_000 });

  // The file's own XMP says it is a full 360, which its 2:1 shape alone would never have told anyone.
  const pano = async () => (await withDb((c) => c.query('SELECT id, status, panorama, "panoProjection" FROM "Photo" WHERE "originalName" = $1 ORDER BY "createdAt" DESC LIMIT 1', ["panorama.jpg"]))).rows[0];
  await expect.poll(async () => (await pano())?.status, { timeout: 30_000, intervals: [1000] }).toBe("READY");
  const row = await pano();
  expect(row.panorama).toBe(true);
  expect(row.panoProjection).toBe("EQUIRECTANGULAR_360");

  // A long copy is kept to pan across, beyond the 1600-pixel one every other photo gets.
  const long = await page.request.get(`/api/photos/${row.id}/pano`);
  expect(long.ok()).toBe(true);

  // Its own page shows it in a viewer that is dragged, and says what it is.
  await page.goto(`/photos/${row.id}`);
  await expect(page.getByTestId("panorama-view")).toBeVisible();
  await expect(page.getByText(/360° panorama/).first()).toBeVisible();

  // And in a grid it gets a tile of its own shape instead of a square crop of its middle.
  await page.goto("/photos");
  const tile = page.locator("li.tile-lazy").filter({ has: page.locator(`img[src*='/api/photos/${row.id}/']`) });
  await expect(tile).toHaveClass(/col-span-2/);
  await expect(tile.getByText("360°")).toBeVisible();

  // Opened big, a tap on it or a drag across it looks around instead of closing the viewer (#73), and with the
  // panorama focused the arrow keys pan it rather than changing photos (#74).
  await tile.locator("img").first().click();
  const dialog = page.getByRole("dialog", { name: "Photo viewer" });
  const view = dialog.getByTestId("panorama-view");
  await expect(view).toBeVisible();
  // What is panned across is a smaller copy: the whole panorama is a link away, as on its own page.
  await expect(dialog.getByTestId("lightbox-full-size")).toHaveAttribute("href", new RegExp(`/api/photos/${row.id}/original\\?`));
  await view.click();
  await expect(dialog).toBeVisible();
  // Wait for the picture, so the drag has something to scroll.
  await expect.poll(() => view.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  const scrolledFrom = await view.evaluate((el) => el.scrollLeft);
  const at = (await view.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.move(at.x + at.width / 2 - 120, at.y + at.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  // The drag really did look around, rather than being swallowed.
  expect(await view.evaluate((el) => el.scrollLeft)).not.toBe(scrolledFrom);
  const counter = dialog.getByTestId("lightbox-counter");
  const before = await counter.textContent();
  await view.focus();
  await page.keyboard.press("ArrowRight");
  await expect(counter).toHaveText(before ?? "");
  await expect(dialog.getByTestId("panorama-view")).toBeVisible();

  // Tab and Shift+Tab go round inside the viewer and never out to the page behind it.
  const inDialog = () => page.evaluate(() => Boolean(document.activeElement?.closest("[role=dialog]")));
  const close = dialog.getByRole("button", { name: "Close" });
  await close.focus();
  await page.keyboard.press("Shift+Tab");
  expect(await inDialog()).toBe(true);
  await expect(close).not.toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press("Tab");
    expect(await inDialog()).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // On a touch screen a tap on the panorama keeps the viewer open too.
  const phone = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 780 } });
  try {
    await signIn(phone, ADMIN);
    const touch = await phone.newPage();
    await touch.goto("/photos");
    await touch.locator("li.tile-lazy").filter({ has: touch.locator(`img[src*='/api/photos/${row.id}/']`) }).locator("img").first().tap();
    const touchDialog = touch.getByRole("dialog", { name: "Photo viewer" });
    await touchDialog.getByTestId("panorama-view").tap();
    await expect(touchDialog).toBeVisible();

    // A flat photograph is made bigger by tapping twice, as the guide says, and back by tapping twice again. The
    // double-click the phone also sends after the second tap must not undo it.
    const flat = (await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = 'acadia' AND p.kind = 'PHOTO' AND NOT p.panorama AND p.status = 'READY' AND p."trashedAt" IS NULL ORDER BY p."createdAt" LIMIT 1`))).rows[0].id as string;
    await touch.goto("/trips/acadia/photos");
    await touch.locator(`button:has(img[src*='/api/photos/${flat}/'])`).first().tap();
    const zoomed = touch.getByRole("dialog", { name: "Photo viewer" }).getByTestId("lightbox-zoom").locator("img");
    await expect(zoomed).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
    const doubleTap = async () => {
      const box = (await zoomed.boundingBox())!;
      await touch.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await touch.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    };
    await doubleTap();
    await expect(zoomed).toHaveCSS("transform", "matrix(2.5, 0, 0, 2.5, 0, 0)");
    await touch.waitForTimeout(400);
    await doubleTap();
    await expect(zoomed).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
  } finally {
    await phone.close();
  }
});

test("a member edits their own photos and reads everyone else's, and a trip is arranged by whoever made it", async ({ browser, context, page }) => {
  await signIn(context, ADMIN);
  const memberEmail = "e2e-member@example.com";
  await inviteFor(memberEmail);
  const memberContext = await browser.newContext();
  await signIn(memberContext, memberEmail);
  const memberPage = await memberContext.newPage();

  // One of the member's own, uploaded here so the test does not depend on what earlier tests left behind.
  await memberPage.goto("/upload");
  await chooseFile(memberPage, "photo-no-gps.jpg");
  await expect(memberPage.getByTestId("upload-progress")).toHaveText("All 1 uploaded.", { timeout: 30_000 });
  const mine = await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "User" u ON u.id = p."uploaderId" WHERE u.email = $1 AND p.kind = 'PHOTO' AND p."trashedAt" IS NULL ORDER BY p."createdAt" DESC LIMIT 1`, [memberEmail]));
  const theirs = await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "User" u ON u.id = p."uploaderId" WHERE u.email = $1 AND p.kind = 'PHOTO' AND p."trashedAt" IS NULL ORDER BY p."createdAt" LIMIT 1`, [ADMIN]));

  // Their own: the details form is there to write in.
  await memberPage.goto(`/photos/${mine.rows[0].id}`);
  await memberPage.waitForLoadState("networkidle");
  await expect(memberPage.getByLabel("Caption")).toBeVisible();
  await expect(memberPage.getByTestId("not-yours")).toHaveCount(0);

  // Somebody else's: the same page, read-only, with the rule said plainly — and the trash still open to them.
  await memberPage.goto(`/photos/${theirs.rows[0].id}`);
  await memberPage.waitForLoadState("networkidle");
  await expect(memberPage.getByTestId("not-yours")).toBeVisible();
  await expect(memberPage.getByLabel("Caption")).toHaveCount(0);
  await expect(memberPage.getByRole("button", { name: /Move to trash/ })).toBeVisible();

  // The server says the same thing to the viewer panel, which is what the lightbox reads.
  const own = await memberPage.request.get(`/api/photos/${mine.rows[0].id}/info`);
  expect((await own.json()).editable).toBe(true);
  const other = await memberPage.request.get(`/api/photos/${theirs.rows[0].id}/info`);
  expect((await other.json()).editable).toBe(false);

  // A trip the admin made is arranged by the admin: no Settings tab for the member, and the page itself says no.
  await memberPage.goto("/trips/acadia");
  await expect(memberPage.getByRole("link", { name: "Settings" })).toHaveCount(0);
  await memberPage.goto("/trips/acadia/settings");
  await expect(memberPage).toHaveURL(/\/trips\/acadia$/);
  await page.goto("/trips/acadia");
  await expect(page.getByRole("link", { name: "Settings" })).toBeVisible();
});

test("an admin chooses how names are checked before words are shown to everyone, and a trip's maker may choose its own", async ({ context, page }) => {
  await signIn(context, ADMIN);
  const albumLevel = async () => (await withDb((c) => c.query(`SELECT "nameCheck"::text AS level FROM "AppSetting" WHERE id = 'app'`))).rows[0]?.level ?? "STRICT";
  const tripLevel = async () => (await withDb((c) => c.query(`SELECT "nameCheck"::text AS level FROM "Trip" WHERE slug = 'acadia'`))).rows[0]?.level ?? null;

  try {
    // The album's: Strict until an admin says otherwise, and each level says what it means.
    await page.goto("/admin");
    const albumForm = page.getByTestId("album-name-check");
    await expect(albumForm.getByRole("radio", { name: /^Strict \(recommended\)/ })).toBeChecked();
    await expect(albumForm).toContainText("an occasional sentence could name a child to strangers");
    await page.waitForLoadState("networkidle");
    await albumForm.getByRole("radio", { name: /^Relaxed/ }).check();
    await albumForm.getByRole("button", { name: "Save name check" }).click();
    await expect.poll(albumLevel).toBe("RELAXED");
    await page.reload();
    await expect(page.getByTestId("album-name-check")).toContainText("Last changed by");

    // A trip follows the album until whoever arranges it says otherwise.
    await page.goto("/trips/acadia/settings");
    const tripForm = page.getByTestId("trip-name-check");
    await expect(tripForm.getByRole("radio", { name: /^Same as the album \(Relaxed\)/ })).toBeChecked();
    await page.waitForLoadState("networkidle");
    await tripForm.getByRole("radio", { name: /^Strict/ }).check();
    await tripForm.getByRole("button", { name: "Save name check" }).click();
    await expect.poll(tripLevel).toBe("STRICT");
  } finally {
    // Back as it was, for the tests after this one, whatever happened above.
    await withDb((c) => c.query(`UPDATE "Trip" SET "nameCheck" = NULL, "nameCheckSetAt" = NULL, "nameCheckSetById" = NULL WHERE slug = 'acadia'`));
    await withDb((c) => c.query(`UPDATE "AppSetting" SET "nameCheck" = 'STRICT', "nameCheckSetAt" = NULL, "nameCheckSetById" = NULL WHERE id = 'app'`));
  }
});

test("a member's review queue is their own uploads, and somebody else's batch is theirs to read, not to mark", async ({ browser }) => {
  // A member of their own, so nothing earlier tests uploaded as a member is in their queue.
  const reviewer = "e2e-reviewer@example.com";
  // Only an invited address may make an account by signing in.
  await inviteFor(reviewer);
  const memberContext = await browser.newContext();
  await signIn(memberContext, reviewer);
  const memberPage = await memberContext.newPage();
  // One of the admin's, unreviewed for the length of this test, which the member must not be offered.
  const admins = await withDb((c) => c.query(`SELECT p.id, p."reviewedAt" FROM "Photo" p JOIN "User" u ON u.id = p."uploaderId" WHERE u.email = $1 AND p.kind = 'PHOTO' AND p."trashedAt" IS NULL ORDER BY p."createdAt" LIMIT 1`, [ADMIN]));
  const adminPhoto = admins.rows[0].id as string;
  let mine: string | null = null;
  try {
    await withDb((c) => c.query(`UPDATE "Photo" SET "reviewedAt" = NULL WHERE id = $1`, [adminPhoto]));
    await memberPage.goto("/upload");
    await chooseFile(memberPage, "photo-no-gps.jpg");
    await expect(memberPage.getByTestId("upload-progress")).toHaveText("All 1 uploaded.", { timeout: 30_000 });
    mine = (await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "User" u ON u.id = p."uploaderId" WHERE u.email = $1 ORDER BY p."createdAt" DESC LIMIT 1`, [reviewer]))).rows[0].id as string;

    await memberPage.goto("/review");
    await expect(memberPage.getByText("1 item of yours not reviewed yet.")).toBeVisible();
    // The queue's own tiles, found by the item they are for: a picture of the same photo can also turn up under
    // "Who might be in these" (a face crop) once face indexing has run, which says nothing about the queue.
    await expect(memberPage.locator(`li[data-photo-id='${mine}']`)).toHaveCount(1);
    await expect(memberPage.locator(`li[data-photo-id='${adminPhoto}']`)).toHaveCount(0);
    // Nor is the admin's photo anywhere else on the page, a face crop included.
    await expect(memberPage.locator(`img[src*='/api/photos/${adminPhoto}/']`)).toHaveCount(0);
    await expect(memberPage.getByRole("button", { name: /Mark all 1 reviewed/ })).toBeVisible();

    // A batch of the admin's: shown, but with the rule said plainly and nothing to press.
    await memberPage.goto(`/review?ids=${adminPhoto}`);
    await expect(memberPage.getByTestId("review-not-yours")).toBeVisible();
    await expect(memberPage.getByRole("button", { name: /Mark all/ })).toHaveCount(0);
  } finally {
    await withDb((c) => c.query(`UPDATE "Photo" SET "reviewedAt" = $2 WHERE id = $1`, [adminPhoto, admins.rows[0].reviewedAt]));
    // The member's upload goes to the trash, so no later count of the album or of a trip finds it.
    if (mine) await withDb((c) => c.query(`UPDATE "Photo" SET "trashedAt" = now(), "trashReason" = 'ACCIDENT' WHERE id = $1`, [mine]));
    await memberContext.close();
  }
});

test("a photo is dragged onto an activity on the timeline, and a selection can be put there without dragging", async ({ context, page }) => {
  await signIn(context, ADMIN);
  const act = await withDb((c) => c.query(`SELECT id, title FROM "Activity" WHERE title = 'Ocean Path loop' LIMIT 1`));
  const activityId = act.rows[0].id as string;
  // A photo of the admin's on the trip but on no activity: the one the timeline shows loose under its day.
  const loose = await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "User" u ON u.id = p."uploaderId" WHERE p."tripId" = (SELECT id FROM "Trip" WHERE slug = 'acadia') AND p."activityId" IS NULL AND p.status = 'READY' AND p."trashedAt" IS NULL AND u.email = $1 ORDER BY p."createdAt" LIMIT 1`, [ADMIN]));
  // Fail, not skip, when an earlier test has filed every one: a skipped check reads as green in CI.
  expect(loose.rows.length, "a photo of the admin's on Acadia with no activity, left by the upload tests").toBeGreaterThan(0);
  const photoId = loose.rows[0].id as string;

  await page.goto("/trips/acadia");
  await page.waitForLoadState("networkidle");
  const tile = page.locator(`li.tile-lazy:has(img[src*='/api/photos/${photoId}/'])`).first();
  await expect(tile).toBeVisible();
  // The drag is played out by hand — one DataTransfer carried from the tile's dragstart to the activity's drop, as
  // a browser does — because Playwright's own drag dispatch does not reach this Chromium build reliably. What is
  // under test is what the album does with the drag: pick the id up, take it, and file the photograph.
  await page.evaluate(({ id, activity }) => {
    const from = document.querySelector(`li.tile-lazy:has(img[src*='/api/photos/${id}/'])`)!;
    const onto = document.querySelector(`[data-testid='drop-activity'][data-drop-target='${activity}']`)!;
    const dt = new DataTransfer();
    from.dispatchEvent(new DragEvent("dragstart", { dataTransfer: dt, bubbles: true, cancelable: true }));
    onto.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true }));
    onto.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, { id: photoId, activity: activityId });

  await expect
    .poll(async () => (await withDb((c) => c.query('SELECT "activityId", "activitySetById" FROM "Photo" WHERE id = $1', [photoId]))).rows[0], { timeout: 20_000, intervals: [1000] })
    .toMatchObject({ activityId });
  const row = (await withDb((c) => c.query('SELECT "activitySetById" FROM "Photo" WHERE id = $1', [photoId]))).rows[0];
  expect(row.activitySetById).not.toBeNull();

  // The same thing without a drag, which is the only way on a phone: select, pick the activity, put them in.
  await withDb((c) => c.query('UPDATE "Photo" SET "activityId" = NULL, "activitySetById" = NULL WHERE id = $1', [photoId]));
  await page.goto("/trips/acadia");
  await page.getByRole("button", { name: "Select photos" }).click();
  await page.getByTestId("day-select").first().click();
  const picker = page.getByTestId("activity-picker");
  await expect(picker).toBeVisible();
  await picker.getByRole("combobox").click();
  await picker.getByRole("option", { name: /Ocean Path loop/ }).click();
  await page.getByRole("button", { name: "Put in", exact: true }).click();
  await expect
    .poll(async () => (await withDb((c) => c.query('SELECT "activityId" FROM "Photo" WHERE id = $1', [photoId]))).rows[0].activityId, { timeout: 20_000, intervals: [1000] })
    .toBe(activityId);
});

test("a cover is chosen from the photographs themselves, by whoever made the trip", async ({ context, page }) => {
  await signIn(context, ADMIN);
  await page.goto("/trips/acadia/settings");
  await page.getByRole("link", { name: "Choose a cover" }).click();
  await expect(page).toHaveURL(/\/trips\/acadia\/cover$/);

  // Nobody has chosen one yet, so the album says which it is leading with.
  const picker = page.getByTestId("cover-picker");
  await expect(picker).toBeVisible();
  const tiles = picker.locator("li");
  const chosen = (await tiles.nth(1).locator("img").getAttribute("src"))?.match(/\/api\/photos\/([^/]+)\//)?.[1];
  await tiles.nth(1).getByRole("button").click();
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT "coverPhotoId" FROM "Trip" WHERE slug = 'acadia'`))).rows[0].coverPhotoId, { timeout: 20_000, intervals: [1000] })
    .toBe(chosen);
  await expect(page.getByText("This one was chosen by hand.")).toBeVisible();

  // And handing it back leaves the album to lead with the earliest photograph again.
  await page.getByRole("button", { name: "Let the album choose" }).click();
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT "coverPhotoId" FROM "Trip" WHERE slug = 'acadia'`))).rows[0].coverPhotoId, { timeout: 20_000, intervals: [1000] })
    .toBeNull();

  // A member who did not make the trip is not offered it, and the page turns them away.
  const memberContext = await context.browser()!.newContext();
  await inviteFor("e2e-member@example.com");
  await signIn(memberContext, "e2e-member@example.com");
  const memberPage = await memberContext.newPage();
  await memberPage.goto("/trips/acadia/photos");
  await expect(memberPage.getByRole("link", { name: "Cover photo" })).toHaveCount(0);
  await memberPage.goto("/trips/acadia/cover");
  await expect(memberPage).toHaveURL(/\/trips\/acadia$/);
});

test("photographs with no place are dropped onto the map, several at a time", async ({ context, page }) => {
  await signIn(context, ADMIN);
  // Something of the admin's with no position at all: the map cannot know where a file with no GPS was taken.
  await withDb((c) => c.query(`UPDATE "Photo" SET lat = NULL, lng = NULL, "gpsSource" = NULL WHERE "originalName" = 'photo-no-exif.jpg'`));
  const waiting = await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "User" u ON u.id = p."uploaderId" WHERE u.email = $1 AND p.lat IS NULL AND p.status = 'READY' AND p."trashedAt" IS NULL ORDER BY p."createdAt" LIMIT 2`, [ADMIN]));
  expect(waiting.rows.length, "photo-no-exif.jpg, uploaded by the admin earlier in this file").toBeGreaterThan(0);

  await page.goto("/place");
  const tray = page.getByTestId("place-tray");
  await expect(tray).toBeVisible();
  // The map itself, drawn by MapLibre. Its tiles never load in here (no way out to the tile server) but the canvas
  // is real, which is all that placing needs: the map turns a point on the screen into a position on the ground.
  const map = page.locator(".maplibregl-canvas");
  await expect(map).toBeVisible({ timeout: 30_000 });

  // Tap one, then tap the map: the path that works on a phone and from a keyboard.
  await tray.locator(`button:has(img[src*='/api/photos/${waiting.rows[0].id}/'])`).click();
  // Near the edge, not the middle: the map opens fitted to the album, so its middle may well be somebody's pin.
  const box = (await map.boundingBox())!;
  await page.mouse.click(box.x + 12, box.y + box.height / 2);
  await expect(page.getByTestId("place-notice")).toContainText("placed");
  await expect
    .poll(async () => (await withDb((c) => c.query('SELECT lat, "gpsSource" FROM "Photo" WHERE id = $1', [waiting.rows[0].id]))).rows[0].gpsSource, { timeout: 20_000, intervals: [1000] })
    .toBe("MANUAL");
  const row = (await withDb((c) => c.query('SELECT lat, lng FROM "Photo" WHERE id = $1', [waiting.rows[0].id]))).rows[0];
  expect(Number(row.lat)).toBeGreaterThan(-90);
  expect(Number(row.lng)).toBeGreaterThan(-180);

  // And it leaves the list of things still waiting.
  await expect(tray.locator(`button:has(img[src*='/api/photos/${waiting.rows[0].id}/'])`)).toHaveCount(0);
});

test("a 3D scan is uploaded, kept whole, and shown in a viewer that can be turned", async ({ context, page }) => {
  await signIn(context, ADMIN);
  await page.goto("/upload");
  await chooseFile(page, "scan.glb");
  await expect(page.getByTestId("upload-progress")).toHaveText("All 1 uploaded.", { timeout: 30_000 });

  const scan = async () => (await withDb((c) => c.query('SELECT id, kind, "scanFormat", status, renditions, "sizeBytes" FROM "Photo" WHERE "originalName" = $1 ORDER BY "createdAt" DESC LIMIT 1', ["scan.glb"]))).rows[0];
  await expect.poll(async () => (await scan())?.status, { timeout: 30_000, intervals: [1000] }).toBe("READY");
  const row = await scan();
  expect(row.kind).toBe("SCAN");
  expect(row.scanFormat).toBe("GLB");
  // Kept exactly as it came: the file the album hands back is the file that was uploaded.
  const file = await page.request.get(`/api/photos/${row.id}/model`);
  expect(file.ok()).toBe(true);
  expect(file.headers()["content-type"]).toContain("model/gltf-binary");
  expect((await file.body()).length).toBe(Number(row.sizeBytes));

  // On its own page it is a viewer, not a broken image — and the first member to open it leaves a still behind,
  // which is the only way the album can ever have a tile for a shape it cannot draw itself.
  await page.goto(`/photos/${row.id}`);
  await expect(page.getByTestId("scan-viewer")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/3D scan \(GLB\)/)).toBeVisible();
  await expect
    .poll(async () => Boolean((await scan())?.renditions), { timeout: 40_000, intervals: [2000] })
    .toBe(true);

  // And the still is a picture of the scan, in the scan's own colours — not the blank rectangle a capture taken
  // before the browser has drawn anything produces, which comes out white on a phone and black on a desktop.
  const thumb = await page.request.get(`/api/photos/${row.id}/thumb`);
  expect(thumb.ok()).toBe(true);
  const { channels } = await sharp(Buffer.from(await thumb.body())).stats();
  expect(stillIsBlank(channels)).toBe(false);
  // And it is the scan's own colours, not the plain grey a mesh is drawn in when its texture never arrived — which
  // is what a policy that would not let the page read its own blobs used to produce.
  const [red, green, blue] = channels.map((c) => c.mean);
  expect(Math.max(Math.abs(red - green), Math.abs(green - blue))).toBeGreaterThan(3);

  // With a still taken, the grids show it like anything else, marked for what it is.
  await page.goto("/photos");
  const tile = page.locator("li.tile-lazy").filter({ has: page.locator(`img[src*='/api/photos/${row.id}/']`) });
  await expect(tile).toBeVisible();
  await expect(tile.getByText("3D")).toBeVisible();

  // And the helper is never shown a scan: there is no photograph in it to describe.
  await page.goto(`/photos/${row.id}`);
  await expect(page.getByText(/never sent to the helper/i)).toBeVisible();

  // A still that came out wrong is not permanent. Whoever may change the scan can throw it away, and the next
  // time the scan is looked at the viewer takes another — otherwise one bad tile would be the tile for good.
  await page.getByTestId("retake-still").click();
  await expect.poll(async () => (await scan())?.renditions, { timeout: 20_000, intervals: [500] }).toBeNull();
  await page.reload();
  await expect(page.getByTestId("scan-viewer")).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => Boolean((await scan())?.renditions), { timeout: 40_000, intervals: [2000] })
    .toBe(true);
});

test("a whole selection is auto-colored in one go, and handed back in one press", async ({ context, page }) => {
  await signIn(context, ADMIN);
  // Photographs of the admin's with nothing on them yet, so what the batch does to them is unambiguous.
  const plain = await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "User" u ON u.id = p."uploaderId" WHERE p."tripId" = (SELECT id FROM "Trip" WHERE slug = 'acadia') AND p.kind = 'PHOTO' AND p.status = 'READY' AND p."trashedAt" IS NULL AND p.edits IS NULL AND u.email = $1 ORDER BY p."createdAt" LIMIT 3`, [ADMIN]));
  const picked = plain.rows.map((r: { id: string }) => r.id);
  expect(picked.length, "an unedited photo of the admin's on Acadia; an earlier test has edited them all").toBeGreaterThan(0);

  await page.goto("/trips/acadia/photos");
  await page.getByRole("button", { name: "Select photos" }).click();
  for (const id of picked) await page.locator(`li.tile-lazy:has(img[src*='/api/photos/${id}/']) button[aria-pressed]`).first().click();

  await page.getByTestId("auto-color").click();
  await expect(page.getByRole("status")).toContainText("Auto color:");
  // The instruction is stored beside the picture; the file that was uploaded is not written over.
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Photo" WHERE id = ANY($1) AND edits->>'auto' = 'true'`, [picked]))).rows[0].n, { timeout: 20_000, intervals: [1000] })
    .toBe(picked.length);

  // And the whole batch goes back with one press, leaving nothing behind on photographs that had nothing before.
  await page.getByTestId("undo-auto-color").click();
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Photo" WHERE id = ANY($1) AND edits IS NOT NULL`, [picked]))).rows[0].n, { timeout: 20_000, intervals: [1000] })
    .toBe(0);
});

test("the uploader reaches the phone's own storage, and names what it will not take", async ({ context, page }) => {
  await signIn(context, ADMIN);
  await page.goto("/upload");
  await page.waitForLoadState("networkidle");

  // The way in that a phone must not read as "open the photo app": narrowing this at all is what sent Android
  // members to Google Photos with no route to their downloads or a folder copied off a camera.
  const browse = page.locator("#photo-file-input");
  await expect(browse).toHaveCount(1);
  expect(await browse.getAttribute("accept")).toBeNull();
  await expect(page.getByRole("button", { name: "Browse files" })).toBeVisible();
  // And the short way round is still there for the usual case.
  await expect(page.locator("#photo-library-input")).toHaveAttribute("accept", "image/*,video/*");
  await expect(page.getByRole("button", { name: "Choose photos" })).toBeVisible();

  // Because nothing narrows the chooser, a member can now pick anything — so anything unwanted is said out loud.
  await page.setInputFiles("#photo-file-input", { name: "tickets.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n") });
  await expect(page.getByRole("alert").getByText(/doesn't take \.pdf files/i)).toBeVisible();
});

test("a batch survives a dropped connection, and says out loud what did not go up", async ({ context, page }) => {
  await signIn(context, ADMIN);
  await page.goto("/upload");
  await page.waitForLoadState("networkidle");

  // The phone locks its screen, or wifi hands over to the mobile network, and whatever was in the air is abandoned.
  // The browser fires neither load nor error for that, so an upload that does not handle it never finishes — and
  // the slot it holds is never given back. Three of those used to stop a long batch dead with no message anywhere.
  let dropped = 0;
  await page.route("**/api/upload", async (route) => {
    if (dropped < 2) {
      dropped += 1;
      return route.abort("connectionreset");
    }
    return route.fallback();
  });

  const six = ["photo-with-gps.jpg", "photo-no-gps.jpg", "photo-no-exif.jpg", "photo-with-gps.jpg", "photo-no-gps.jpg", "photo-no-exif.jpg"];
  await page.locator("#photo-file-input").first().setInputFiles(six.map((n) => fixture(n)));

  // Every one of them arrives, the two that were dropped having been tried again rather than abandoned.
  await expect(page.getByTestId("upload-progress")).toContainText("All 6 uploaded.", { timeout: 45_000 });
  expect(dropped).toBe(2);
  await expect(page.getByTestId("upload-failures")).toHaveCount(0);
});

test("a file the album will not take is named in the summary, with a way to try the rest again", async ({ context, page }) => {
  await signIn(context, ADMIN);
  await page.goto("/upload");
  await page.waitForLoadState("networkidle");

  // A refusal is final — sending it again would get the same answer — so it is said plainly rather than retried.
  await page.route("**/api/upload", (route) =>
    route.fulfill({ status: 415, contentType: "application/json", body: JSON.stringify({ error: "Unsupported file type: photo-no-exif.jpg" }) }),
  );
  await page.locator("#photo-file-input").first().setInputFiles(fixture("photo-no-exif.jpg"));

  const failures = page.getByTestId("upload-failures");
  await expect(failures).toBeVisible({ timeout: 60_000 });
  await expect(failures).toContainText("1 file did not go up");
  await expect(failures).toContainText("Unsupported file type");
  await expect(page.getByTestId("retry-failed")).toBeVisible();

  // And the way back: with the album taking them again, one press puts the failed ones back on the queue.
  await page.unroute("**/api/upload");
  await page.getByTestId("retry-failed").click();
  await expect(page.getByTestId("upload-progress")).toContainText("All 1 uploaded.", { timeout: 60_000 });
});

test("files already on their way keep the trip they were added with when the trip is changed", async ({ context, page }) => {
  await signIn(context, ADMIN);
  const trips = (await withDb((c) => c.query(`SELECT id, slug, title FROM "Trip" WHERE slug IN ('yosemite', 'acadia') ORDER BY slug`))).rows as { id: string; slug: string; title: string }[];
  const [acadia, yosemite] = trips;
  expect(trips).toHaveLength(2);
  await page.goto(`/upload?trip=${yosemite.slug}`);
  await page.waitForLoadState("networkidle");

  // Every request is held until the trip has been changed, and then turned away, so nothing is kept: only which trip
  // each one was sent to matters here.
  const seen: { name: string; trip: string | null }[] = [];
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  await page.route("**/api/upload", async (route) => {
    const h = route.request().headers();
    seen.push({ name: decodeURIComponent(h["x-file-name"] ?? ""), trip: h["x-trip-id"] ?? null });
    await held;
    await route.fulfill({ status: 415, contentType: "application/json", body: JSON.stringify({ error: "Held for the test" }) });
  });
  const jpeg = fs.readFileSync(fixture("photo-no-exif.jpg"));
  const file = (name: string) => ({ name, mimeType: "image/jpeg", buffer: jpeg });
  await page.locator("#photo-file-input").first().setInputFiles(["first-1.jpg", "first-2.jpg", "first-3.jpg", "first-4.jpg"].map(file));
  // Three go at once; the fourth waits its turn.
  await expect.poll(() => seen.length).toBe(3);

  const picker = page.getByTestId("trip-picker").getByRole("combobox");
  await picker.click();
  await picker.fill(acadia.title);
  await page.getByRole("option", { name: acadia.title }).first().click();
  await page.locator("#photo-file-input").first().setInputFiles(["then-1.jpg", "then-2.jpg"].map(file));
  release();

  await expect.poll(() => seen.length, { timeout: 30_000 }).toBe(6);
  expect(seen.filter((s) => s.name.startsWith("first-")).map((s) => s.trip)).toEqual([yosemite.id, yosemite.id, yosemite.id, yosemite.id]);
  expect(seen.filter((s) => s.name.startsWith("then-")).map((s) => s.trip)).toEqual([acadia.id, acadia.id]);
  // And the batch stayed on the page through the change, all six of it.
  await expect(page.getByTestId("upload-failures")).toContainText("6 files did not go up", { timeout: 30_000 });
});

test("a batch keeps going when the member leaves the page, and what did not make it is waiting for them", async ({ context, page }) => {
  test.setTimeout(240_000);
  await signIn(context, ADMIN);
  await page.goto("/upload");
  await page.waitForLoadState("networkidle");
  const tag = randomUUID().slice(0, 8);
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  const answered: string[] = [];
  await page.route("**/api/upload", async (route) => {
    const name = decodeURIComponent(route.request().headers()["x-file-name"] ?? "");
    await held;
    // One of the four the album turns down, so there is something to come back to.
    if (name.startsWith("refused-")) await route.fulfill({ status: 415, contentType: "application/json", body: JSON.stringify({ error: "Turned down for the test" }) });
    else await route.fallback();
    answered.push(name);
  });
  const names = [`away-1-${tag}.jpg`, `away-2-${tag}.jpg`, `away-3-${tag}.jpg`, `refused-${tag}.jpg`];
  const pictures = await Promise.all(names.map(() => newPicture("photo-no-exif.jpg")));
  await page.locator("#photo-file-input").first().setInputFiles(names.map((name, i) => ({ name, mimeType: "image/jpeg", buffer: pictures[i] })));

  // Off to the home page while they are still on their way.
  await page.locator('header a[href="/"]').first().click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("upload-pill")).toBeVisible();
  release();
  await expect.poll(() => answered.length, { timeout: 60_000 }).toBe(4);
  // The pill turns to what did not make it only once the rest are processed, and that is the worker's pace, not the
  // page's: late in a full run it still has earlier tests' jobs in hand. So wait on the photographs themselves.
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Photo" WHERE "originalName" LIKE $1 AND status = 'READY'`, [`away-%-${tag}.jpg`]))).rows[0].n, { timeout: 150_000 })
    .toBe(3);

  // Once the rest are done, the pill stays to say one did not make it, and leads back to the list.
  const review = page.getByTestId("upload-pill-review");
  await expect(review).toContainText("1 file didn't make it", { timeout: 30_000 });
  await review.click();
  await expect(page).toHaveURL(/\/upload/);
  await expect(page.getByTestId("upload-failures")).toContainText(`refused-${tag}.jpg`);
  // Seen there, so the pill has nothing more to say.
  await expect(page.getByTestId("upload-pill")).toHaveCount(0);
});

test("a file over the size limit is refused by name before any of it is sent", async ({ context, page }) => {
  await signIn(context, ADMIN);
  await page.goto("/upload");
  await page.waitForLoadState("networkidle");
  const sent: string[] = [];
  await page.route("**/api/upload", (route) => {
    sent.push(decodeURIComponent(route.request().headers()["x-file-name"] ?? ""));
    return route.fulfill({ status: 415, contentType: "application/json", body: JSON.stringify({ error: "Not kept in this test" }) });
  });
  // The e2e server holds scans to 2 MB (MAX_SCAN_UPLOAD_BYTES), well under the photo limit a scan used to get.
  await page.locator('input[type="file"]').first().setInputFiles({ name: "splat.ply", mimeType: "application/octet-stream", buffer: Buffer.alloc(3 * 1024 * 1024, 1) });
  const refused = page.locator('ul[role="alert"]');
  await expect(refused).toContainText("splat.ply");
  await expect(refused).toContainText("up to 2 MB");
  // A small one after it does go: once its request is seen, the big one plainly never was.
  await page.locator('input[type="file"]').first().setInputFiles({ name: "small.ply", mimeType: "application/octet-stream", buffer: Buffer.alloc(1024, 1) });
  await expect.poll(() => sent).toEqual(["small.ply"]);
});

test("the overview shows a handful of the trip at random, and picks again when asked", async ({ context, page }) => {
  await signIn(context, ADMIN);
  // Enough photographs on the trip that the same ten twice running would be a coincidence worth failing on. Earlier
  // tests upload them and processing is a background job, so this waits for them rather than skipping itself when
  // it happens to look early — a test that quietly stands down is a test that is not testing anything.
  const readyCount = async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Photo" WHERE "tripId" = (SELECT id FROM "Trip" WHERE slug = 'acadia') AND status = 'READY' AND "trashedAt" IS NULL`))).rows[0].n;
  await expect.poll(readyCount, { timeout: 60_000, intervals: [1000] }).toBeGreaterThan(10);

  const shown = async () => page.locator("li.tile-lazy img").evaluateAll((imgs) => imgs.map((i) => (i as HTMLImageElement).src.match(/\/api\/photos\/([^/]+)\//)?.[1] ?? "").join(","));
  await page.goto("/trips/acadia/overview");
  await expect(page.getByRole("heading", { name: "A few from this trip" })).toBeVisible();
  const first = await shown();
  expect(first.split(",").filter(Boolean).length).toBeLessThanOrEqual(10);

  // Asking again gives a different handful; a shuffle that never moves is not a shuffle.
  await expect
    .poll(async () => {
      await page.getByTestId("show-another").click();
      await page.waitForTimeout(600);
      return (await shown()) !== first;
    }, { timeout: 30_000, intervals: [500] })
    .toBe(true);
});

test("a trip's photos can be searched and filtered, and paging keeps the narrowing", async ({ context, page }) => {
  await signIn(context, ADMIN);
  // A caption nothing else has, so what comes back is unambiguous.
  const row = (await withDb((c) => c.query(`SELECT id FROM "Photo" WHERE "tripId" = (SELECT id FROM "Trip" WHERE slug = 'acadia') AND kind = 'PHOTO' AND status = 'READY' AND "trashedAt" IS NULL ORDER BY "createdAt" LIMIT 1`))).rows[0];
  await withDb((c) => c.query(`UPDATE "Photo" SET caption = $1 WHERE id = $2`, ["a puffin on the rocks", row.id]));

  await page.goto("/trips/acadia/photos");
  await page.getByPlaceholder("Search this trip").fill("puffin");
  await page.getByRole("button", { name: "Search" }).click();

  // The narrowed gallery is an ordinary address, so it can be kept or sent to somebody.
  await expect(page).toHaveURL(/q=puffin/);
  await expect(page.locator("li.tile-lazy")).toHaveCount(1);
  await expect(page.locator(`li.tile-lazy img[src*='/api/photos/${row.id}/']`)).toBeVisible();
  await expect(page.getByRole("heading", { level: 2 })).toContainText("of");

  // A search with nothing behind it says so rather than looking like an empty album.
  await page.goto("/trips/acadia/photos?q=zzzznothing");
  await expect(page.getByTestId("no-matches")).toBeVisible();

  // Filtering by kind is the same mechanism; 3D scans are not photographs and drop out.
  await page.goto("/trips/acadia/photos?kind=SCAN");
  const scans = (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Photo" WHERE "tripId" = (SELECT id FROM "Trip" WHERE slug = 'acadia') AND kind = 'SCAN' AND "trashedAt" IS NULL`))).rows[0].n;
  await expect(page.locator("li.tile-lazy")).toHaveCount(scans);

  // And clearing puts the whole trip back.
  await page.goto("/trips/acadia/photos?q=puffin");
  await page.getByTestId("clear-filters").click();
  await expect(page).toHaveURL(/\/trips\/acadia\/photos$/);
  await expect(page.locator("li.tile-lazy").first()).toBeVisible();
});

test("a photo in the trash stops being a cover, and stops looking out of the People page", async ({ context, page }) => {
  await signIn(context, ADMIN);
  const row = (await withDb((c) => c.query(`
    SELECT p.id, t.slug FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId"
    WHERE p.status = 'READY' AND p."trashedAt" IS NULL ORDER BY p."createdAt" LIMIT 1`))).rows[0];
  const coll = (await withDb((c) => c.query(`SELECT id, slug FROM "Collection" ORDER BY "createdAt" LIMIT 1`))).rows[0];

  // Chosen by hand as the cover of both, which is how a photograph goes on being the album's face after it is gone.
  await withDb((c) => c.query(`UPDATE "Trip" SET "coverPhotoId" = $1 WHERE slug = $2`, [row.id, row.slug]));
  if (coll) await withDb((c) => c.query(`UPDATE "Collection" SET "coverPhotoId" = $1 WHERE id = $2`, [row.id, coll.id]));

  await page.goto("/");
  await expect(page.locator(`img[src*='/api/photos/${row.id}/']`).first()).toBeVisible();

  await withDb((c) => c.query(`UPDATE "Photo" SET "trashedAt" = now(), "trashedById" = (SELECT id FROM "User" WHERE email = $1), "trashReason" = 'ACCIDENT' WHERE id = $2`, [ADMIN, row.id]));

  // Gone from the front page, and from the picture a link preview would draw — the album picks another itself.
  await page.goto("/");
  await expect(page.locator(`img[src*='/api/photos/${row.id}/']`)).toHaveCount(0);
  if (coll) {
    await page.goto(`/collections/${coll.slug}`);
    expect(await page.content()).not.toContain(row.id);
  }
  // And nowhere among the faces, where a trashed photograph used to go on looking out of the People page.
  await page.goto("/people");
  await expect(page.locator(`img[src*='/api/photos/${row.id}/']`)).toHaveCount(0);

  // Its own page still opens for whoever holds the link, and says plainly what happened to it.
  await page.goto(`/photos/${row.id}`);
  await expect(page.getByText("In the trash.")).toBeVisible();

  // Restoring puts the chosen cover back: nothing was thrown away to make it stop counting.
  await withDb((c) => c.query(`UPDATE "Photo" SET "trashedAt" = NULL, "trashedById" = NULL, "trashReason" = NULL WHERE id = $1`, [row.id]));
  await page.goto("/");
  await expect(page.locator(`img[src*='/api/photos/${row.id}/']`).first()).toBeVisible();

  await withDb((c) => c.query(`UPDATE "Trip" SET "coverPhotoId" = NULL WHERE slug = $1`, [row.slug]));
  if (coll) await withDb((c) => c.query(`UPDATE "Collection" SET "coverPhotoId" = NULL WHERE id = $1`, [coll.id]));
});

test("existing photographs are put on a trip by searching for them, by place and by nothing having claimed them", async ({ context, page }) => {
  await signIn(context, ADMIN);
  // A photograph nothing has claimed: on no trip and in no collection, with a place written on it.
  const loose = (await withDb((c) => c.query(`
    SELECT p.id FROM "Photo" p
    WHERE p."tripId" IS NULL AND p.status = 'READY' AND p."trashedAt" IS NULL
      AND NOT EXISTS (SELECT 1 FROM "CollectionItem" ci WHERE ci."photoId" = p.id)
    ORDER BY p."createdAt" LIMIT 1`))).rows[0];
  expect(loose, "a photo on no trip and in no collection, left by an earlier test").toBeTruthy();
  await withDb((c) => c.query(`UPDATE "Photo" SET "placeName" = $1, lat = 44.2223, lng = -68.3372 WHERE id = $2`, ["Bass Harbor Head Light", loose.id]));

  // The trip's gallery now offers a way in; trips had none before, uploads reached them only by date.
  await page.goto("/trips/acadia/photos");
  await page.getByRole("link", { name: "Add existing photos" }).click();
  await expect(page).toHaveURL(/\/trips\/acadia\/add$/);

  // The place a member wrote is searchable, which it was not before.
  await page.goto("/trips/acadia/add?q=Bass+Harbor");
  await expect(page.locator(`li:has(img[src*='/api/photos/${loose.id}/'])`)).toBeVisible();

  // So is a distance from a point: a mile of the lighthouse reaches it, a mile of Yosemite does not.
  await page.goto("/trips/acadia/add?lat=44.2223&lng=-68.3372&miles=1&place=Bass+Harbor+Head+Light");
  await expect(page.getByTestId("add-photos")).toContainText("within 1 mile of Bass Harbor Head Light");
  await expect(page.locator(`li:has(img[src*='/api/photos/${loose.id}/'])`)).toBeVisible();
  await page.goto("/trips/acadia/add?lat=37.8651&lng=-119.5383&miles=1");
  await expect(page.locator(`li:has(img[src*='/api/photos/${loose.id}/'])`)).toHaveCount(0);

  // And the check for the pile nothing has claimed, which is what the picker is mostly for.
  await page.goto("/trips/acadia/add?loose=1");
  await expect(page.getByTestId("add-photos")).toContainText("in no trip and no collection");
  const tile = page.locator(`li:has(img[src*='/api/photos/${loose.id}/'])`);
  await expect(tile).toBeVisible();
  await tile.locator("button").first().click();
  await page.getByTestId("picker-add").click();

  await expect(page).toHaveURL(/\/trips\/acadia\/photos\?added=1$/);
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT "tripId" FROM "Photo" WHERE id = $1`, [loose.id]))).rows[0].tripId, { timeout: 20_000, intervals: [500] })
    .not.toBeNull();
});

test("photographs are taken off a trip and out of a collection, and stay in the album", async ({ context, page }) => {
  await signIn(context, ADMIN);
  const onTrip = (await withDb((c) => c.query(`
    SELECT p.id FROM "Photo" p WHERE p."tripId" = (SELECT id FROM "Trip" WHERE slug = 'acadia')
      AND p.status = 'READY' AND p."trashedAt" IS NULL ORDER BY p."createdAt" DESC LIMIT 1`))).rows[0];

  // Taking something off a trip is one press, as taking it out of a collection already was.
  await page.goto("/trips/acadia/photos");
  await page.getByRole("button", { name: "Select photos" }).click();
  await page.locator(`li.tile-lazy:has(img[src*='/api/photos/${onTrip.id}/']) button[aria-pressed]`).first().click();
  await page.getByTestId("remove-from-trip").click();

  // It is off the trip but still in the album — nothing anyone uploaded is lost by tidying an arrangement of it.
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT "tripId", "trashedAt" FROM "Photo" WHERE id = $1`, [onTrip.id]))).rows[0], { timeout: 20_000, intervals: [500] })
    .toEqual({ tripId: null, trashedAt: null });
  await expect(page.getByRole("status")).toContainText("taken off this trip");
  await page.goto("/photos");
  // The grid loads its pictures as they come into view, so find the tile by its id and bring it into view first.
  const stillThere = page.locator(`li[data-photo-id="${onTrip.id}"]`);
  await stillThere.scrollIntoViewIfNeeded();
  await expect(stillThere.locator("img[src*='/api/photos/']")).toBeVisible();

  // And the same out of a collection, which now says what it did rather than leaving a shorter grid to explain it.
  const inCollection = (await withDb((c) => c.query(`
    SELECT ci."photoId" AS id, c.slug FROM "CollectionItem" ci JOIN "Collection" c ON c.id = ci."collectionId"
    JOIN "Photo" p ON p.id = ci."photoId" WHERE p."trashedAt" IS NULL AND p.status = 'READY'
    ORDER BY c.slug, ci.position, ci."createdAt" LIMIT 1`))).rows[0];
  // Earlier tests put photographs into collections; if none is there, that is a failure to report, not to skip past.
  expect(inCollection, "no collection has anything in it").toBeTruthy();
  await page.goto(`/collections/${inCollection.slug}/photos`);
  await page.getByRole("button", { name: "Select photos" }).click();
  const tile = page.locator(`li[data-photo-id="${inCollection.id}"]`);
  await tile.scrollIntoViewIfNeeded();
  await tile.locator("button[aria-pressed]").first().click();
  await page.getByTestId("remove-from-collection").click();
  await expect(page.getByRole("status")).toContainText("taken out of this collection");
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "CollectionItem" WHERE "photoId" = $1 AND "collectionId" = (SELECT id FROM "Collection" WHERE slug = $2)`, [inCollection.id, inCollection.slug]))).rows[0].n, { timeout: 20_000, intervals: [500] })
    .toBe(0);
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Photo" WHERE id = $1 AND "trashedAt" IS NULL`, [inCollection.id]))).rows[0].n)
    .toBe(1);
});

test("a file the album already has, sent to a trip or a collection, is put there instead of copied, and a collection takes uploads on its own page", async ({ context, page }) => {
  await signIn(context, ADMIN);
  const bytes = await newPicture("photo-with-gps.jpg");
  const rows = async () => (await withDb((c) => c.query(`SELECT id, "tripId" FROM "Photo" WHERE "originalName" = 'filed.jpg' AND "trashedAt" IS NULL`))).rows as { id: string; tripId: string | null }[];
  const trip = (await withDb((c) => c.query(`SELECT id, slug FROM "Trip" WHERE slug = 'acadia'`))).rows[0] as { id: string; slug: string };
  const collection = (await withDb((c) => c.query(`SELECT id, slug FROM "Collection" ORDER BY "createdAt" LIMIT 1`))).rows[0] as { id: string; slug: string };
  expect(collection).toBeTruthy();

  // Up once, onto no trip in particular: wherever its own date files it, it is somewhere other than chosen.
  await page.goto("/upload");
  await chooseSameFile(page, "filed.jpg", bytes);
  await expect.poll(async () => (await rows()).length, { timeout: 60_000, intervals: [500] }).toBe(1);
  const [first] = await rows();
  await withDb((c) => c.query(`UPDATE "Photo" SET "tripId" = NULL, "activityId" = NULL WHERE id = $1`, [first.id]));

  try {
    // Sent again, to a trip: the same photograph goes onto it, and there is still only one.
    await page.goto(`/upload?trip=${trip.slug}`);
    await chooseSameFile(page, "filed.jpg", bytes);
    await expect(page.getByTestId("filed-here")).toContainText("put where you chose instead of being copied", { timeout: 60_000 });
    expect(await rows()).toEqual([{ id: first.id, tripId: trip.id }]);

    // And to a collection, uploaded on the collection's own page: into it, and still on its trip.
    await page.goto(`/collections/${collection.slug}`);
    await page.waitForLoadState("networkidle");
    await page.getByTestId("collection-upload-open").click();
    await page.getByTestId("collection-upload-device").click();
    const here = page.getByTestId("collection-upload");
    // Something new first, which goes straight into the collection as it arrives.
    const fresh = await newPicture("photo-with-gps.jpg");
    await here.locator('input[type="file"]').first().setInputFiles({ name: "straight-in.jpg", mimeType: "image/jpeg", buffer: fresh });
    await expect
      .poll(async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "CollectionItem" ci JOIN "Photo" p ON p.id = ci."photoId" WHERE p."originalName" = 'straight-in.jpg' AND ci."collectionId" = $1`, [collection.id]))).rows[0].n, { timeout: 60_000, intervals: [500] })
      .toBe(1);
    // Then the one the album already has.
    await here.locator('input[type="file"]').first().setInputFiles({ name: "filed.jpg", mimeType: "image/jpeg", buffer: bytes });
    await expect(page.getByTestId("filed-here")).toBeVisible({ timeout: 60_000 });
    await expect
      .poll(async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "CollectionItem" WHERE "photoId" = $1 AND "collectionId" = $2`, [first.id, collection.id]))).rows[0].n)
      .toBe(1);
    expect(await rows()).toEqual([{ id: first.id, tripId: trip.id }]);
  } finally {
    await withDb((c) => c.query(`DELETE FROM "CollectionItem" WHERE "photoId" IN (SELECT id FROM "Photo" WHERE id = $1 OR "originalName" = 'straight-in.jpg')`, [first.id]));
    await withDb((c) => c.query(`UPDATE "Photo" SET "trashedAt" = now(), "trashReason" = 'DUPLICATE' WHERE id = $1 OR "originalName" = 'straight-in.jpg'`, [first.id]));
  }
});

test("the same file twice is one photograph, and the copies already in the album fold together", async ({ context, page }) => {
  await signIn(context, ADMIN);
  // One particular file, sent twice. The first goes up; the second is the same bytes and must add nothing.
  const twice = await newPicture("photo-with-gps.jpg");
  const rows = async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Photo" WHERE "originalName" = $1`, ["twice.jpg"]))).rows[0].n;

  await page.goto("/upload");
  await chooseSameFile(page, "twice.jpg", twice);
  await expect.poll(rows, { timeout: 60_000, intervals: [500] }).toBe(1);

  await page.goto("/upload");
  await chooseSameFile(page, "twice.jpg", twice);
  await expect(page.getByTestId("already-here")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("already-here")).toContainText("already in the album");
  expect(await rows()).toBe(1);

  // For the copies an older album already collected, the admin page folds each set into one.
  const keeper = (await withDb((c) => c.query(`SELECT id FROM "Photo" WHERE "originalName" = $1`, ["twice.jpg"]))).rows[0];
  // A second row with the same bytes, as an album from before this would have ended up with.
  const copy = (await withDb((c) => c.query(
    `INSERT INTO "Photo" (id, "uploaderId", "originalName", "mimeType", "storageKey", "originalPath", "sizeBytes", status, "contentHash", caption, "createdAt", "updatedAt")
     SELECT 'dupe-' || substr(md5(random()::text), 1, 12), "uploaderId", 'copy.jpg', "mimeType", "storageKey", "originalPath", "sizeBytes", 'READY', "contentHash", 'A caption only the copy had', now(), now()
     FROM "Photo" WHERE id = $1 RETURNING id`, [keeper.id]))).rows[0];

  await page.goto("/admin");
  await expect(page.getByTestId("fold-duplicates")).toBeVisible();
  await page.getByTestId("fold-duplicates").click();
  await expect(page.getByRole("status")).toContainText("folded into", { timeout: 30_000 });

  // The copy is in the trash as a duplicate, and what only it knew is now on the one that was kept.
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT "trashedAt" IS NOT NULL AS gone, "trashReason" FROM "Photo" WHERE id = $1`, [copy.id]))).rows[0], { timeout: 20_000, intervals: [500] })
    .toEqual({ gone: true, trashReason: "DUPLICATE" });
  expect((await withDb((c) => c.query(`SELECT caption FROM "Photo" WHERE id = $1`, [keeper.id]))).rows[0].caption).toBe("A caption only the copy had");
});

test("a photograph says it is done as soon as it is done, while the rest are still going up", async ({ context, page }) => {
  test.setTimeout(180_000);
  await signIn(context, ADMIN);
  await withDb((c) => c.query(`DELETE FROM "Photo" WHERE "originalName" LIKE 'slow-%'`));
  await page.goto("/upload");
  await page.waitForLoadState("networkidle");

  // A phone on a slow connection, which is the only place this ever went wrong. Asking the album how the
  // processing was going used to be put off every time anything in the list changed, and a file crawling upwards
  // reports its progress continuously — so the question was never once asked until the whole batch had stopped
  // moving, and photographs finished half a minute earlier still said "Processing…". On a fast connection the
  // same fault costs half a second, which is why it never showed up here until it was measured throttled.
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 40, downloadThroughput: 5_000_000, uploadThroughput: 300_000 });

  const tag = randomUUID().slice(0, 8);
  const pictures = await Promise.all(Array.from({ length: 4 }, () => newPicture("photo-with-gps.jpg")));
  const files = Array.from({ length: 4 }, (_, i) => ({
    name: `slow-${tag}-${i}.jpg`,
    mimeType: "image/jpeg",
    // The first is small and the rest are large on purpose. Sending them all has to take far longer than the wait
    // between asking, and the first one has to be finished and processed while the others are still climbing —
    // four of a size leaves that to chance, and a machine that processes slowly enough finishes the batch first.
    buffer: Buffer.concat([pictures[i], Buffer.alloc(i === 0 ? 150_000 : 3_000_000, i + 1)]),
  }));
  const started = Date.now();
  await page.locator("#photo-file-input").setInputFiles(files);

  // Wait for the album itself to finish one of them, then for its tile to say so.
  const firstDone = async () => (await withDb((c) => c.query(`SELECT id FROM "Photo" WHERE "originalName" LIKE 'slow-' || $1 || '%' AND status = 'READY' ORDER BY "updatedAt" LIMIT 1`, [tag]))).rows[0]?.id ?? null;
  await expect.poll(firstDone, { timeout: 120_000, intervals: [200] }).not.toBeNull();
  const readyAt = Date.now();
  const id = await firstDone();

  await expect(page.locator(`img[src*='/api/photos/${id}/']`)).toBeVisible({ timeout: 30_000 });
  const lag = Date.now() - readyAt;

  // The point of the whole thing: it said so while the others were still going up, not after they had all landed.
  await expect(page.getByTestId("upload-progress")).not.toContainText("All 4 uploaded.");
  // And promptly — a couple of rounds of asking, not a couple of minutes.
  expect(lag, `tile lagged ${lag}ms behind the album finishing the photograph`).toBeLessThan(15_000);
  console.log(`[timing] ready at +${readyAt - started}ms, tile showed ${lag}ms later`);
});

test("a batch whose progress checks go missing keeps its photographs, and says so without failing any", async ({ context, page }) => {
  // Four missed answers in a row, backed off as they are, is most of a minute: the length of the thing being tested.
  test.setTimeout(150_000);
  await signIn(context, ADMIN);
  await withDb((c) => c.query(`DELETE FROM "Photo" WHERE "originalName" LIKE 'blip-%'`));
  await page.goto("/upload");
  await page.waitForLoadState("networkidle");

  // A phone that locks its screen or changes networks while a hundred photographs are being processed misses an
  // answer or two. That used to mark every photograph still processing as failed, and list them all as ones the
  // album could not keep — when every one of them was safe on the server. Here the first four answers go missing.
  let missing = 4;
  await page.route("**/api/photos/status**", async (route) => {
    if (missing > 0) {
      missing -= 1;
      return route.fulfill({ status: 502, body: "Bad gateway" });
    }
    return route.continue();
  });
  const pictures = await Promise.all([1, 2, 3].map(() => newPicture("photo-with-gps.jpg")));
  await page.locator('input[type="file"]').first().setInputFiles(
    [1, 2, 3].map((n) => ({ name: `blip-${n}.jpg`, mimeType: "image/jpeg", buffer: pictures[n - 1] })),
  );

  // It says it has lost touch, and fails nothing.
  await expect(page.getByTestId("status-trouble")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("status-trouble")).toContainText("safe on the server");
  await expect(page.locator("li span.text-red-600")).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);

  // And once the answers come back, every one of them turns out fine and the notice goes away.
  await expect(page.getByTestId("upload-progress")).toHaveText("All 3 uploaded.", { timeout: 60_000 });
  await expect(page.locator("ul li img")).toHaveCount(3);
  await expect(page.getByTestId("status-trouble")).toHaveCount(0);
  expect((await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Photo" WHERE "originalName" LIKE 'blip-%' AND status = 'READY'`))).rows[0].n).toBe(3);
  await withDb((c) => c.query(`DELETE FROM "Photo" WHERE "originalName" LIKE 'blip-%'`));
});

test("the admin page says who has been looking, and tells a secret link from the family", async ({ browser, context, page }) => {
  await signIn(context, ADMIN);
  await createTrip({ slug: "visitors", title: "Counted Trip", start: "2025-07-01", end: "2025-07-05", visibility: "LINK", shareToken: "counted-secret-token", ownerEmail: ADMIN });

  // A member reads the trip.
  await page.goto("/trips/visitors");
  await page.waitForLoadState("networkidle");

  // And somebody the link was sent to opens it, in a browser that has never signed in. A different page of the
  // trip on purpose: everything here comes from one address with one browser, so the same page within the minute
  // would rightly be counted as the same person looking twice.
  const stranger = await browser.newContext();
  const theirPage = await stranger.newPage();
  await theirPage.goto("/share/counted-secret-token/map");
  await theirPage.waitForLoadState("networkidle");
  await expect(theirPage.getByText("Shared with you")).toBeVisible();
  await theirPage.waitForLoadState("networkidle");
  await stranger.close();

  const counted = async () =>
    (await withDb((c) => c.query(`SELECT kind FROM "Visit" v JOIN "Trip" t ON t.id = v."tripId" WHERE t.slug = 'visitors'`))).rows.map((r) => r.kind).sort();
  await expect.poll(counted, { timeout: 20_000 }).toEqual(["MEMBER", "SHARE"]);

  // From here on nothing should be written down at all: reading the Admin page is administering the album,
  // not looking at it. ("Nothing with section 'other'" would not say that — plenty of ordinary pages are 'other'.)
  const before = (await withDb((c) => c.query("SELECT now() AS t"))).rows[0].t as Date;
  await page.goto("/admin?days=7#visitors");
  await expect(page.getByTestId("visitor-summary")).toContainText("by family signed in");
  const trip = page.locator("li", { hasText: "Counted Trip" }).first();
  await expect(trip).toContainText("1 on the secret link");
  // Every member is listed, whether or not they have read anything lately.
  await expect(page.getByTestId("visitor-members")).toContainText(ADMIN);

  // The window is the admin's to choose, and the choice survives the page.
  await page.getByRole("link", { name: "30 days" }).click();
  await expect(page).toHaveURL(/days=30/);
  await expect(page.getByTestId("visitor-summary")).toContainText("in the last 30 days");

  const since = await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Visit" WHERE at > $1`, [before]));
  expect(since.rows[0].n).toBe(0);
});

test("an unnamed group shows the faces themselves, and each one can be disowned or called a pet", async ({ context, page }) => {
  test.setTimeout(240_000);
  await signIn(context, ADMIN);
  await page.goto("/admin");
  await page.waitForLoadState("networkidle");
  const turnOn = page.getByRole("button", { name: "Turn on face detection" });
  if (await turnOn.count()) await turnOn.click();
  await expect(page.getByText("scanning new photos")).toBeVisible();

  // Start from nothing, so the groups on the page are the ones this test made. The photograph matters: the album
  // recognises whoever has been named already, and a fixture somebody else's test has named arrives proposed
  // rather than unnamed — this one is nobody, so it lands in a group waiting for a name.
  await withDb((c) => c.query('DELETE FROM "Face"'));
  await withDb((c) => c.query('DELETE FROM "FaceCluster" WHERE "personId" IS NULL'));
  // Count faces on this test's own photographs only. The sweep is meanwhile working through whatever earlier tests
  // uploaded, so however clean the table is made first, a count of the whole of it is somebody else's arithmetic.
  const uploaded: string[] = [];
  const uploadOne = async (faces: number) => {
    await page.goto("/upload");
    await chooseFile(page, "photo-no-exif.jpg");
    await expect(page.locator("img[src*='/api/photos/']")).toBeVisible({ timeout: 30_000 });
    const mineNow = (await withDb((c) => c.query(`SELECT id FROM "Photo" ORDER BY "createdAt" DESC LIMIT 1`))).rows[0].id as string;
    if (!uploaded.includes(mineNow)) uploaded.push(mineNow);
    await expect
      .poll(async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Face" WHERE status = 'DETECTED' AND "photoId" = ANY($1)`, [uploaded]))).rows[0].n, { timeout: 60_000, intervals: [1000] })
      .toBe(faces);
  };
  // The same face twice: one group of two, which is what a family disowning one of them actually has.
  await uploadOne(1);
  await uploadOne(2);

  // Address this group by its id throughout: the sweep quietly scans whatever else earlier tests uploaded, so
  // "the first group on the page" and "how many groups there are" are both somebody else's business.
  const groupId = (await withDb((c) => c.query(`SELECT "clusterId" AS id FROM "Face" WHERE status = 'DETECTED' AND "photoId" = ANY($1) LIMIT 1`, [uploaded]))).rows[0].id;
  const mine = (await withDb((c) => c.query(`SELECT id FROM "Face" WHERE "clusterId" = $1 AND status = 'DETECTED'`, [groupId]))).rows.map((r) => r.id as string);
  expect(mine).toHaveLength(2);

  await page.goto("/people");
  const card = page.locator(`[data-cluster="${groupId}"]`);
  await expect(card.getByText("2 faces that look alike")).toBeVisible();

  // The faces are actually drawn. They used to be grey circles: the picture was positioned against its own width
  // rather than the circle's, which threw the crop clean outside, so each circle showed its own empty background.
  const thumb = card.locator("img").first();
  await expect(thumb).toBeVisible();
  const drawn = await thumb.evaluate((img: HTMLImageElement) => {
    const circle = img.parentElement!.getBoundingClientRect();
    const picture = img.getBoundingClientRect();
    return {
      loaded: img.naturalWidth > 0,
      // The picture has to cover the circle on every side, or part of the circle is showing nothing.
      covers: picture.left <= circle.left + 0.5 && picture.top <= circle.top + 0.5 && picture.right >= circle.right - 0.5 && picture.bottom >= circle.bottom - 0.5,
    };
  });
  expect(drawn.loaded, "the face crop's picture never loaded").toBe(true);
  expect(drawn.covers, "the picture does not cover the circle, so the circle is showing its own background").toBe(true);

  // "That one is not them": among relatives who look alike, the cousin leaves the group and waits on her own.
  await card.getByRole("button", { name: "not them" }).nth(1).click();
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Face" WHERE "clusterId" = $1`, [groupId]))).rows[0].n, { timeout: 15_000 })
    .toBe(1);
  const moved = await withDb((c) => c.query(`SELECT id, status, "clusterId" FROM "Face" WHERE id = ANY($1) AND "clusterId" IS DISTINCT FROM $2`, [mine, groupId]));
  expect(moved.rows).toHaveLength(1);
  // It is still a face waiting for a name, in a group of its own.
  expect(moved.rows[0].status).toBe("DETECTED");
  expect(moved.rows[0].clusterId).not.toBeNull();

  // "That is not a face at all": a statue keeps its row, without a template, so a re-scan knows the spot.
  await page.goto("/people");
  await page.locator(`[data-cluster="${groupId}"]`).getByRole("button", { name: "not a face" }).first().click();
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Face" WHERE id = ANY($1) AND status = 'NOT_A_FACE' AND embedding IS NULL AND "clusterId" IS NULL`, [mine]))).rows[0].n, { timeout: 15_000 })
    .toBe(1);

  // A group that is really the family's dog is named as the dog.
  await page.goto("/people");
  await page.locator("#pet-name").fill("Rufus");
  await page.locator("#pet-species").selectOption("DOG");
  await page.getByRole("button", { name: "Add pet" }).click();
  await expect(page.getByRole("link", { name: /Rufus/ })).toBeVisible();

  const leftOver = (await withDb((c) => c.query(`SELECT "clusterId" AS id FROM "Face" WHERE id = ANY($1) AND status = 'DETECTED'`, [mine]))).rows[0].id;
  const forPet = page.locator(`[data-cluster="${leftOver}"]`);
  await forPet.getByLabel("Someone already named?").selectOption({ label: "Rufus" });
  await expect(forPet.getByText(/spotted by the animal detector/)).toBeVisible();
  await forPet.getByRole("button", { name: "Name these faces" }).click();
  const rufus = await withDb((c) => c.query(`SELECT id FROM "Person" WHERE name = 'Rufus'`));
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Face" WHERE "personId" = $1 AND status = 'CONFIRMED'`, [rufus.rows[0].id]))).rows[0].n, { timeout: 15_000 })
    .toBeGreaterThan(0);
  // A dog is spotted by the animal detector, never by face, so no template is kept for it.
  expect((await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Face" WHERE "personId" = $1 AND embedding IS NOT NULL`, [rufus.rows[0].id]))).rows[0].n).toBe(0);
});

test("somebody the album missed is tagged by pointing at them, and can agree to be named in descriptions", async ({ context, page }) => {
  test.setTimeout(180_000);
  await signIn(context, ADMIN);
  const photo = await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = 'acadia' AND p.kind = 'PHOTO' AND p.status = 'READY' ORDER BY p."createdAt" LIMIT 1`));
  const photoId = photo.rows[0].id as string;
  await page.goto(`/photos/${photoId}`);
  await page.waitForLoadState("networkidle");

  // Point at somebody in the picture and say who they are: the detector never found this one.
  await page.getByTestId("tag-someone").click();
  const surface = page.getByTestId("photo-tag-surface");
  const box = (await surface.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.35);
  await page.getByLabel("Their name").fill("Great-Aunt Vi");
  await page.getByRole("button", { name: "Tag", exact: true }).click();
  await expect(page.getByTestId("photo-tag").filter({ hasText: "Great-Aunt Vi" })).toBeVisible();

  const tag = await withDb((c) => c.query(`SELECT f.id, f.box, f.confidence, f.status, f."clusterId", p.id AS "personId", p."nameInDescriptions" FROM "Face" f JOIN "Person" p ON p.id = f."personId" WHERE f."photoId" = $1 AND p.name = 'Great-Aunt Vi'`, [photoId]));
  expect(tag.rows).toHaveLength(1);
  // A tag is a caption with a position: no template, no group, nothing recognised from it.
  expect(tag.rows[0]).toMatchObject({ status: "CONFIRMED", confidence: 0, clusterId: null, nameInDescriptions: false });
  expect(Number(tag.rows[0].box[0])).toBeGreaterThan(0.2);
  const templates = await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Face" WHERE id = $1 AND embedding IS NOT NULL`, [tag.rows[0].id]));
  expect(templates.rows[0].n).toBe(0);

  // Being named in the descriptions is its own decision, and an admin records it on the person's page.
  const personId = tag.rows[0].personId as string;
  await withDb((c) => c.query(`UPDATE "Person" SET birthday = '1938-04-02' WHERE id = $1`, [personId]));
  await page.goto(`/people/${personId}`);
  await page.getByTestId("name-in-descriptions").click();
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT "nameInDescriptions" FROM "Person" WHERE id = $1`, [personId]))).rows[0].nameInDescriptions, { timeout: 15_000 })
    .toBe(true);

  // Which is what puts the item in the "describe again, now that people are named" run.
  await withDb((c) => c.query(`UPDATE "Photo" SET "annotatedAt" = now() - interval '1 day' WHERE id = $1`, [photoId]));
  await page.goto("/admin");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("What to ask for").selectOption("names");
  await page.getByRole("button", { name: "Estimate" }).click();
  const status = page.getByRole("status").first();
  await expect(status).toContainText("would be sent");
  expect(Number((await status.textContent())!.match(/(\d+) items? would be sent/)![1])).toBeGreaterThan(0);

  // And the tag comes off again.
  await page.goto(`/photos/${photoId}`);
  await page.getByTestId("tag-someone").click();
  await page.getByRole("button", { name: "Remove the tag for Great-Aunt Vi" }).click();
  await expect
    .poll(async () => (await withDb((c) => c.query(`SELECT count(*)::int AS n FROM "Face" WHERE "photoId" = $1 AND "personId" = $2`, [photoId, personId]))).rows[0].n, { timeout: 15_000 })
    .toBe(0);
});

test("the timeline shows every day at once, with a panel down the side to reach any of them", async ({ context, page }) => {
  test.setTimeout(180_000);
  await signIn(context, ADMIN);
  // Spread the trip's photographs over months, so the timeline is long enough to need navigating.
  const trip = await withDb((c) => c.query(`SELECT id FROM "Trip" WHERE slug = 'acadia'`));
  const ids = await withDb((c) => c.query(`SELECT id FROM "Photo" WHERE "tripId" = $1 AND status = 'READY' AND "trashedAt" IS NULL ORDER BY "createdAt" LIMIT 6`, [trip.rows[0].id]));
  expect(ids.rows.length).toBeGreaterThan(2);
  for (const [i, row] of ids.rows.entries()) {
    // Off any activity as well: a photograph filed on one is shown inside that activity's card, under the
    // activity's day rather than its own, so re-dating it alone would not give the timeline a new day.
    await withDb((c) => c.query(`UPDATE "Photo" SET "takenAt" = $2, "takenAtSource" = 'EXIF_OFFSET', "tzOffsetMin" = 0, "activityId" = NULL WHERE id = $1`, [row.id, new Date(Date.UTC(2025, 5 + i, 3 + i, 12))]));
  }

  await page.goto("/trips/acadia");
  await page.waitForLoadState("networkidle");

  // Every day the trip holds is on the page: no cursor in the address, and nothing offering a later page.
  const days = page.locator("section[id^='day-']");
  await expect.poll(async () => days.count(), { timeout: 20_000 }).toBeGreaterThanOrEqual(ids.rows.length);
  await expect(page.getByRole("link", { name: /Later days/ })).toHaveCount(0);
  expect(page.url()).not.toContain("after=");

  // The panel lists the same days, gathered by month, and says how much the whole thing holds.
  const nav = page.getByTestId("timeline-nav");
  await expect(nav).toBeVisible();
  await expect(nav).toContainText(/\d+ photos over \d+ days/);
  expect(await nav.locator("a[data-day]").count()).toBe(await days.count());

  // Pressing a day in the panel goes to it, and the panel marks where you are.
  const last = nav.locator("a[data-day]").last();
  const target = (await last.getAttribute("data-day"))!;
  await last.click();
  await expect(page.locator(`#${target}`)).toBeInViewport({ timeout: 10_000 });
  await expect.poll(async () => nav.locator(`a[data-day="${target}"][aria-current="true"]`).count(), { timeout: 10_000 }).toBe(1);

  // A month folds away without taking its neighbours with it.
  const months = nav.locator("button[aria-expanded]");
  const before = await nav.locator("a[data-day]").count();
  await months.first().click();
  await expect.poll(async () => nav.locator("a[data-day]").count()).toBeLessThan(before);
});

test("a search can ask for a particular person or pet, and the rest of the questions wait behind a fold", async ({ browser, context, page }) => {
  await signIn(context, ADMIN);
  // Somebody on exactly one of this trip's photographs. A tag is a face with a box and no confidence, which is the
  // same thing to a search as a name the detector's find was confirmed with.
  const two = await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = 'acadia' AND p.status = 'READY' AND p."trashedAt" IS NULL ORDER BY p.id LIMIT 2`));
  expect(two.rows.length).toBe(2);
  const [photoId, otherId] = two.rows.map((r) => r.id as string);
  const admin = await withDb((c) => c.query(`SELECT id FROM "User" WHERE email = $1`, [ADMIN]));
  const personId = randomUUID();
  const alsoId = randomUUID();
  const tag = async (person: string, photo: string) =>
    withDb((c) => c.query(`INSERT INTO "Face" (id, "photoId", "personId", status, box, confidence, "createdAt") VALUES ($1, $2, $3, 'CONFIRMED', '{"x":0.1,"y":0.1,"w":0.2,"h":0.2}'::jsonb, 0, now())`, [randomUUID(), photo, person]));
  await withDb((c) => c.query(`INSERT INTO "Person" (id, kind, name, "createdById", "createdAt", "updatedAt") VALUES ($1, 'PET', $2, $3, now(), now())`, [personId, `Biscuit ${personId.slice(0, 4)}`, admin.rows[0].id]));
  await withDb((c) => c.query(`INSERT INTO "Person" (id, kind, name, "createdById", "createdAt", "updatedAt") VALUES ($1, 'HUMAN', $2, $3, now(), now())`, [alsoId, `Ada ${alsoId.slice(0, 4)}`, admin.rows[0].id]));
  // The pet is on one photograph; the person is on that one and on a second, so "both" is narrower than "either".
  await tag(personId, photoId);
  await tag(alsoId, photoId);
  await tag(alsoId, otherId);

  await page.goto("/trips/acadia");
  // The words are all the form shows to begin with; everything else waits behind the fold.
  const more = page.getByTestId("advanced-filters");
  await expect(more).toBeVisible();
  await expect(page.getByTestId("who-filter")).toBeHidden();
  await more.getByText("More ways to narrow").click();
  await expect(page.getByTestId("who-filter")).toBeVisible();
  // And what the uploader box is choosing is said out loud rather than left as a bare "Anyone".
  await expect(more.getByText("Uploaded by")).toBeVisible();

  // The pet is offered under its own heading, and asking for it gives exactly the one photograph it is on.
  await page.getByTestId("who-filter").selectOption(personId);
  await page.getByTestId("advanced-filters").getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(new RegExp(`person=${personId}`));
  await expect(page.getByTestId("timeline-count")).toContainText(/1 of \d+ items/);
  await expect(page.locator(`li.tile-lazy:has(img[src*='/api/photos/${photoId}/'])`)).toHaveCount(1);
  // Arriving at a narrowed link shows why it is narrowed rather than hiding the reason behind the fold.
  await expect(page.getByTestId("who-filter")).toBeVisible();

  // The person alone is on two of them.
  await page.goto(`/trips/acadia?person=${alsoId}`);
  await expect(page.getByTestId("timeline-count")).toContainText(/2 of \d+ items/);

  // Both at once means the ones they are both in, not either of them: back to the single photograph they share.
  await page.getByTestId("who-filter").selectOption([personId, alsoId]);
  await page.getByTestId("advanced-filters").getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(new RegExp(`person=${personId}[^]*person=${alsoId}|person=${alsoId}[^]*person=${personId}`));
  await expect(page.getByTestId("timeline-count")).toContainText(/1 of \d+ items/);
  await expect(page.locator(`li.tile-lazy:has(img[src*='/api/photos/${photoId}/'])`)).toHaveCount(1);
  // Both are still shown as chosen, so the page says what it was asked.
  expect(await page.getByTestId("who-filter").evaluate((el) => [...(el as HTMLSelectElement).selectedOptions].length)).toBe(2);

  // The same question on the album-wide search, which reaches every trip.
  await page.goto(`/search?q=&person=${personId}`);
  await expect(page.getByTestId("who-filter")).toBeVisible();
  // The words and the filters are one form: Enter in the box keeps the person, and the box is not a form of its own.
  await expect(page.locator("form form")).toHaveCount(0);
  await page.locator("main").getByRole("searchbox", { name: "Search photos" }).fill("lobster");
  await page.locator("main").getByRole("searchbox", { name: "Search photos" }).press("Enter");
  await expect(page).toHaveURL(new RegExp(`q=lobster[^]*person=${personId}`));

  // A visitor who is not family can neither see the question nor ask it by hand.
  await setVisibility("acadia", "PUBLIC");
  const anon = await browser.newContext();
  const anonPage = await anon.newPage();
  await anonPage.goto(`/trips/acadia?person=${personId}`);
  await expect(anonPage.getByTestId("who-filter")).toHaveCount(0);
  // Unnarrowed: the whole trip is there, not the one photograph the person is on.
  await expect(anonPage.locator("section[id^='day-']").first()).toBeVisible();
  expect(await anonPage.locator("li.tile-lazy").count()).toBeGreaterThan(1);
  await anon.close();
  await setVisibility("acadia", "PRIVATE");

  await withDb((c) => c.query(`DELETE FROM "Face" WHERE "personId" = ANY($1)`, [[personId, alsoId]]));
  await withDb((c) => c.query(`DELETE FROM "Person" WHERE id = ANY($1)`, [[personId, alsoId]]));
});

test("the map can be asked where something was, and shows only those places", async ({ context, page }) => {
  await signIn(context, ADMIN);
  // A photograph of this trip that has a place on it, given a word of its own to be found by.
  const placed = await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = 'acadia' AND p.status = 'READY' AND p."trashedAt" IS NULL AND p.lat IS NOT NULL ORDER BY p.id LIMIT 1`));
  expect(placed.rows.length).toBe(1);
  const id = placed.rows[0].id as string;
  await withDb((c) => c.query(`UPDATE "Photo" SET caption = 'thunderhole qqx' WHERE id = $1`, [id]));

  await page.goto("/trips/acadia/map");
  await expect(page.getByTestId("map-count")).toBeVisible();
  const all = Number((await page.getByTestId("map-count").textContent())!.match(/(\d+) photo/)![1]);
  expect(all).toBeGreaterThan(1);

  await page.getByPlaceholder("Search this trip").fill("thunderhole qqx");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/q=thunderhole/);
  // Only where that one was taken, and the tracks go with it: a narrowed map is the matches and nothing else.
  await expect(page.getByTestId("map-count")).toHaveText(/0 tracks · 1 photo$/);

  // A question with no answer says it is a question with no answer, not that nothing has been placed.
  await page.goto("/trips/acadia/map?q=qqzznothingatall");
  await expect(page.getByTestId("map-no-matches")).toBeVisible();

  // And the same question on the album-wide map, where it reaches every trip.
  await page.goto("/map?q=thunderhole+qqx");
  await expect(page.getByTestId("map-count")).toHaveText(/0 tracks · 1 photo$/);

  await withDb((c) => c.query(`UPDATE "Photo" SET caption = NULL WHERE id = $1`, [id]));
});

test("a trip opens on its timeline, which can be asked for one photograph and still shows the day around it", async ({ context, page }) => {
  await signIn(context, ADMIN);

  // The trip's own address is the timeline now: the days, not a summary.
  await page.goto("/trips/acadia");
  await expect(page.getByTestId("timeline-nav")).toBeVisible();
  await expect(page.locator("section[id^='day-']").first()).toBeVisible();
  // The tab for it is the first one and is the one marked, and what shapes the trip is at the far end.
  const tabs = page.getByTestId("trip-tabs").locator("li a");
  const labels = await tabs.allInnerTexts();
  expect(labels[0]).toBe("Timeline");
  expect(labels.indexOf("Photos")).toBeGreaterThan(labels.indexOf("Map"));
  expect(labels.indexOf("Overview")).toBeGreaterThan(labels.indexOf("Photos"));
  expect(labels[labels.length - 1]).toBe("Settings");
  // Each tab has its own page title, and on a phone the tabs wrap rather than running off the side.
  await page.goto("/trips/acadia/map");
  await expect(page).toHaveTitle(/^Map · .*Acadia/);
  await page.setViewportSize({ width: 360, height: 740 });
  const box = await page.getByTestId("trip-tabs").getByRole("link", { name: "Overview" }).boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(360);
  await page.setViewportSize({ width: 1280, height: 720 });

  // The address it used to live at still works, so a link somebody kept goes on working.
  await page.goto("/trips/acadia/timeline");
  await expect(page).toHaveURL(/\/trips\/acadia$/);

  // Give one photograph on the trip a word of its own to be found by.
  const mine = await withDb((c) => c.query(`SELECT p.id, p."takenAt" FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = 'acadia' AND p.status = 'READY' AND p."trashedAt" IS NULL AND p."takenAt" IS NOT NULL ORDER BY p."takenAt" LIMIT 1`));
  const id = mine.rows[0].id as string;
  await withDb((c) => c.query(`UPDATE "Photo" SET caption = 'thunderhole zzq' WHERE id = $1`, [id]));

  await page.goto("/trips/acadia");
  const before = await page.locator("section[id^='day-']").count();
  await page.getByPlaceholder("Search this trip").fill("thunderhole zzq");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/q=thunderhole/);
  // Narrowed in place: the one that matches, still under the day it was taken.
  await expect(page.getByTestId("timeline-count")).toContainText(/1 of \d+ items/);
  await expect(page.locator("section[id^='day-']")).toHaveCount(1);
  expect(before).toBeGreaterThan(1);
  await expect(page.locator(`li.tile-lazy:has(img[src*='/api/photos/${id}/'])`)).toHaveCount(1);

  // A whole day can be picked up from a heading, on a gathering as well as on a trip. This is a control that asks
  // the selection for its state and renders nothing at all when there is none, so a page that forgot to offer one
  // lost every "Select this day" on it without a word.
  for (const where of ["/trips/acadia", "/collections/best-of-2025"]) {
    await page.goto(where);
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Select photos" }).click();
    const day = page.getByTestId("day-select").first();
    await expect(day).toHaveText("Select this day");
    await day.click();
    await expect(day).toHaveText("Clear");
    await expect(page.getByText(/\d+ selected/).first()).toBeVisible();
  }

  // And a question with no answer says so rather than showing an empty timeline.
  await page.goto("/trips/acadia?q=qqzzxnothing");
  await expect(page.getByTestId("no-matches")).toBeVisible();
  await page.getByTestId("clear-filters").click();
  await expect(page).toHaveURL(/\/trips\/acadia$/);
  await withDb((c) => c.query(`UPDATE "Photo" SET caption = NULL WHERE id = $1`, [id]));
});

test("on a phone the day heading itself opens the whole timeline to choose from", async ({ context, page }) => {
  await signIn(context, ADMIN);
  // A phone, where there is no room for the panel beside the path — and the heading is the only thing always on screen.
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto("/trips/acadia");
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("timeline-nav")).toBeHidden();

  await page.getByTestId("day-jump").first().click();
  const sheet = page.getByTestId("day-jump-sheet");
  await expect(sheet).toBeVisible();
  // Every day is offered, and the one being read is marked.
  const days = page.locator("section[id^='day-']");
  expect(await sheet.locator("[data-day-jump]").count()).toBe(await days.count());
  await expect(sheet.locator('[data-day-jump][aria-current="true"]')).toHaveCount(1);
  // It is a modal sheet for the keyboard too (#128): focus starts on the day being read, Tab stays inside, and
  // Escape hands focus back to the heading that opened it.
  await expect(sheet.locator('[data-day-jump][aria-current="true"]')).toBeFocused();
  const inSheet = () => page.evaluate(() => Boolean(document.activeElement?.closest("[data-testid=day-jump-sheet]")));
  const buttons = await sheet.locator("button").count();
  for (let i = 0; i < buttons + 2; i++) {
    await page.keyboard.press("Tab");
    expect(await inSheet()).toBe(true);
  }
  // Round the ends explicitly: Shift+Tab from Close (the first stop) lands on the last entry, and Tab brings it back.
  const closeButton = sheet.locator("[data-day-jump-close]");
  await closeButton.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(sheet.locator("button").last()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(closeButton).toBeFocused();
  // Closing hands focus back to the heading that opened it.
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId("day-jump").first()).toBeFocused();
  await page.getByTestId("day-jump").first().click();
  await expect(sheet).toBeVisible();

  // Choosing a day takes focus there, not back to where the sheet was opened.
  const last = sheet.locator("[data-day-jump]").last();
  const target = (await last.getAttribute("data-day-jump"))!;
  await last.click();
  await expect(sheet).toBeHidden();
  await expect(page.locator(`#${target}`)).toBeInViewport({ timeout: 10_000 });
  expect(await page.evaluate((id) => Boolean(document.activeElement?.closest(`#${id}`)), target)).toBe(true);
});

test("a day's count includes the photographs on its activities, and its activities are listed under it", async ({ context, page }) => {
  await signIn(context, ADMIN);
  const trip = await withDb((c) => c.query(`SELECT id FROM "Trip" WHERE slug = 'acadia'`));
  const tripId = trip.rows[0].id as string;
  const ids = await withDb((c) => c.query(`SELECT id FROM "Photo" WHERE "tripId" = $1 AND status = 'READY' AND "trashedAt" IS NULL ORDER BY "createdAt" LIMIT 3`, [tripId]));
  expect(ids.rows.length).toBe(3);
  // A day of its own, far from the rest: one photograph loose in the morning and two on an afternoon walk.
  const activityId = `act-${randomUUID()}`;
  await withDb((c) => c.query(`INSERT INTO "Activity" (id, "tripId", title, type, "startTime", "endTime", "updatedAt") VALUES ($1, $2, 'Ocean Path walk', 'HIKE', $3, $4, now())`, [activityId, tripId, new Date(Date.UTC(2031, 2, 14, 14)), new Date(Date.UTC(2031, 2, 14, 16))]));
  const at = (h: number) => new Date(Date.UTC(2031, 2, 14, h));
  await withDb((c) => c.query(`UPDATE "Photo" SET "takenAt" = $2, "tzOffsetMin" = 0, "takenAtSource" = 'EXIF_OFFSET', "activityId" = NULL WHERE id = $1`, [ids.rows[0].id, at(9)]));
  for (const row of ids.rows.slice(1)) {
    await withDb((c) => c.query(`UPDATE "Photo" SET "takenAt" = $2, "tzOffsetMin" = 0, "takenAtSource" = 'EXIF_OFFSET', "activityId" = $3 WHERE id = $1`, [row.id, at(15), activityId]));
  }

  try {
    await page.goto("/trips/acadia");
    await page.waitForLoadState("networkidle");
    const nav = page.getByTestId("timeline-nav");
    await expect(nav).toBeVisible();
    const day = nav.locator('a[data-day="day-2031-03-14"]');
    // Three, not two: the walk counts for its photographs, not as one thing.
    await expect(day).toContainText("3");
    await expect(page.locator("#day-2031-03-14 li.tile-lazy")).toHaveCount(3);

    // The walk sits under its day in the panel, with its own count, and takes you to its card.
    const walk = nav.locator(`a[data-activity="day-2031-03-14-${activityId}"]`);
    await expect(walk).toContainText("Ocean Path walk");
    await expect(walk).toContainText("2");
    await page.evaluate(() => window.scrollTo(0, 0));
    await walk.click();
    await expect(page.locator(`#day-2031-03-14-${activityId}`)).toBeInViewport({ timeout: 10_000 });

    // And on a phone, the same list of days carries the same walk.
    await page.setViewportSize({ width: 390, height: 780 });
    await page.getByTestId("day-jump").first().click();
    const sheet = page.getByTestId("day-jump-sheet");
    await expect(sheet.locator(`[data-activity-jump="day-2031-03-14-${activityId}"]`)).toContainText("Ocean Path walk");
  } finally {
    await withDb((c) => c.query(`UPDATE "Photo" SET "activityId" = NULL WHERE "activityId" = $1`, [activityId]));
    await withDb((c) => c.query(`DELETE FROM "Activity" WHERE id = $1`, [activityId]));
  }
});

test("a ride past midnight stays under the day it began, and the next day points back to it", async ({ context, page }) => {
  await signIn(context, ADMIN);
  const trip = await withDb((c) => c.query(`SELECT id FROM "Trip" WHERE slug = 'acadia'`));
  const tripId = trip.rows[0].id as string;
  const ids = await withDb((c) => c.query(`SELECT id FROM "Photo" WHERE "tripId" = $1 AND status = 'READY' AND "trashedAt" IS NULL ORDER BY "createdAt" LIMIT 2`, [tripId]));
  expect(ids.rows.length).toBe(2);
  // Two days of their own, far from the rest (New York, UTC-4): a ride from 22:30 on 20 March to 01:15 the next
  // morning with a photograph at 00:40, and one loose at 09:00 on the 21st.
  const activityId = `act-${randomUUID()}`;
  const before = await withDb((c) => c.query(`SELECT id, "takenAt", "tzOffsetMin", "takenAtSource", "activityId" FROM "Photo" WHERE id = ANY($1)`, [ids.rows.map((r) => r.id)]));
  await withDb((c) => c.query(`INSERT INTO "Activity" (id, "tripId", title, type, "startTime", "endTime", "updatedAt") VALUES ($1, $2, 'Night ride', 'BIKE', $3, $4, now())`, [activityId, tripId, new Date("2031-03-21T02:30:00Z"), new Date("2031-03-21T05:15:00Z")]));
  await withDb((c) => c.query(`UPDATE "Photo" SET "takenAt" = $2, "tzOffsetMin" = -240, "takenAtSource" = 'EXIF_OFFSET', "activityId" = $3 WHERE id = $1`, [ids.rows[0].id, new Date("2031-03-21T04:40:00Z"), activityId]));
  await withDb((c) => c.query(`UPDATE "Photo" SET "takenAt" = $2, "tzOffsetMin" = -240, "takenAtSource" = 'EXIF_OFFSET', "activityId" = NULL WHERE id = $1`, [ids.rows[1].id, new Date("2031-03-21T13:00:00Z")]));

  try {
    await page.goto("/trips/acadia");
    await page.waitForLoadState("networkidle");
    // One card, under the day the ride began, holding the photograph from after midnight.
    await expect(page.locator(`[id$="-${activityId}"]`)).toHaveCount(1);
    await expect(page.locator(`#day-2031-03-20-${activityId} li.tile-lazy`)).toHaveCount(1);
    // The next day opens with a pointer to it rather than a copy, and holds only its own photograph.
    const pointer = page.locator("#day-2031-03-21").getByTestId("activity-continued");
    await expect(pointer).toHaveText("Continued from Thu, Mar 20: Night ride");
    await expect(page.locator("#day-2031-03-21 li.tile-lazy")).toHaveCount(1);
    // Each day counts its photographs once.
    const nav = page.getByTestId("timeline-nav");
    await expect(nav.locator('a[data-day="day-2031-03-20"] span.text-xs')).toHaveText("1");
    await expect(nav.locator('a[data-day="day-2031-03-21"] span.text-xs')).toHaveText("1");
    // And the pointer takes you to the card.
    await pointer.getByRole("link", { name: "Night ride" }).click();
    await expect(page.locator(`#day-2031-03-20-${activityId}`)).toBeInViewport({ timeout: 10_000 });
  } finally {
    for (const r of before.rows) {
      await withDb((c) => c.query(`UPDATE "Photo" SET "takenAt" = $2, "tzOffsetMin" = $3, "takenAtSource" = $4, "activityId" = $5 WHERE id = $1`, [r.id, r.takenAt, r.tzOffsetMin, r.takenAtSource, r.activityId]));
    }
    await withDb((c) => c.query(`UPDATE "Photo" SET "activityId" = NULL WHERE "activityId" = $1`, [activityId]));
    await withDb((c) => c.query(`DELETE FROM "Activity" WHERE id = $1`, [activityId]));
  }
});

/**
 * Let a map finish loading in here. There is no way out to a tile server, and MapLibre does not add its own layers
 * until the first tiles have answered, so every request that would leave the machine is given a blank tile.
 */
async function blankTiles(page: Page) {
  const blank = await sharp({ create: { width: 256, height: 256, channels: 3, background: "#e8e6df" } }).png().toBuffer();
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) =>
    route.request().url().endsWith(".png") ? route.fulfill({ contentType: "image/png", body: blank }) : route.fulfill({ status: 404, body: "" }),
  );
}

test("the map's rings can be colored by day, by activity, or by who uploaded, and remember the choice", async ({ browser, context, page }) => {
  await signIn(context, ADMIN);
  await blankTiles(page);
  await page.goto("/trips/acadia/map");
  await expect(page.getByTestId("map-count")).toBeVisible();
  // The bar across the top fits a laptop for an admin, who has the most places to go: nothing scrolls sideways, the
  // search box and More are on screen, and the rest is one press away behind "More", from the keyboard too.
  for (const width of [1024, 1263, 1280, 1366, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await expect(page.getByRole("searchbox", { name: "Search photos" }).first()).toBeInViewport();
    await expect(page.getByTestId("nav-more")).toBeInViewport();
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByTestId("nav-more").focus();
  await page.keyboard.press("Enter");
  const more = page.locator("#more-menu");
  await expect(more.getByRole("link", { name: "Admin", exact: true })).toBeVisible();
  await expect(more).toContainText("Signed in as");
  await page.keyboard.press("Escape");
  await expect(more).toHaveCount(0);
  await expect(page.getByTestId("nav-more")).toBeFocused();
  const photos = Number((await page.getByTestId("map-count").textContent())!.match(/(\d+) photo/)![1]);
  expect(photos).toBeGreaterThan(1);
  const picker = page.getByTestId("map-colour-by").getByRole("combobox");
  // Whether the single-photograph rings are showing, once the map has drawn its layers; null until then.
  const ringsShown = () =>
    page.evaluate(() => {
      type Probe = { getLayer(l: string): unknown; getLayoutProperty(l: string, p: string): string };
      const map = (document.querySelector(".maplibregl-map") as (HTMLElement & { __map?: Probe }) | null)?.__map;
      return map?.getLayer("photo-rings") ? map.getLayoutProperty("photo-rings", "visibility") : null;
    });

  // Uncolored to begin with: the trip's own markers, and no legend.
  await expect(page.getByTestId("map-legend")).toHaveCount(0);
  await expect.poll(ringsShown).toBe("none");

  for (const by of ["Day", "Activity", "Who uploaded"]) {
    await picker.selectOption({ label: by });
    const legend = page.getByTestId("map-legend");
    await expect(legend).toBeVisible();
    // Every photograph on the map is in the legend exactly once.
    const counts = await legend.locator("li span:last-child").allTextContents();
    expect(counts.reduce((n, t) => n + Number(t), 0)).toBe(photos);
    await expect.poll(ringsShown).toBe("visible");
    if (by === "Day") await page.screenshot({ path: "test-results/map-days.png", fullPage: true });
  }
  await page.screenshot({ path: "test-results/map-rings.png", fullPage: true });
  // The choice and its key sit on top of the map, and the way to place photos directly under it.
  const bar = (await page.getByTestId("map-colour-by").boundingBox())!;
  const drawn = (await page.locator(".maplibregl-canvas").boundingBox())!;
  const place = (await page.getByTestId("open-place").boundingBox())!;
  expect(bar.y + bar.height).toBeLessThanOrEqual(drawn.y);
  expect(place.y).toBeGreaterThanOrEqual(drawn.y + drawn.height);

  // Remembered on this device.
  await page.reload();
  await expect(page.getByTestId("map-colour-by").getByRole("combobox")).toHaveValue("uploader");
  await expect(page.getByTestId("map-legend")).toBeVisible();

  // Somebody who is not signed in can color by day or activity, but who uploaded what is for the family only.
  await setVisibility("acadia", "PUBLIC");
  const anon = await browser.newContext();
  try {
    const anonPage = await anon.newPage();
    const res = await anonPage.request.get("/api/trips/acadia/geojson");
    const body = await res.json();
    expect(body.photos.points.length).toBeGreaterThan(0);
    // Not a name, and not even a key to tell one uploader's photographs from another's.
    expect(body.rings.uploader).toBeNull();
    expect(body.photos.points.every((p: unknown[]) => p[6] === null)).toBe(true);
    const clicked = await (await anonPage.request.get(`/api/map/photos?ids=${body.photos.points[0][0]}`)).json();
    expect(clicked.photos).toHaveLength(1);
    expect(clicked.photos[0].uploadedBy).toBeNull();
    await anonPage.goto("/trips/acadia/map");
    const theirs = anonPage.getByTestId("map-colour-by").getByRole("combobox");
    await expect(theirs).toBeVisible();
    await expect(theirs.locator("option")).toHaveText(["Nothing", "Day", "Activity"]);
  } finally {
    await anon.close();
    await setVisibility("acadia", "PRIVATE");
  }
});

test("on a phone, photographs are chosen below the map, then placed by tapping the spot, and a mistake is one press to undo", async ({ context, page }) => {
  test.setTimeout(120_000);
  await signIn(context, ADMIN);
  await blankTiles(page);
  await page.setViewportSize({ width: 390, height: 844 });
  // Two of the admin's photographs on the trip with no place at all, and one more with a word to be found by.
  const mine = `FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" JOIN "User" u ON u.id = p."uploaderId" WHERE t.slug = 'acadia' AND u.email = $1 AND p.status = 'READY' AND p."trashedAt" IS NULL AND p.kind = 'PHOTO'`;
  // One that is already on the map, from its camera, and two more to take off it.
  const placed = await withDb((c) => c.query(`SELECT p.id, p.lat, p.lng, p."gpsSource", p.caption ${mine} AND p.lat IS NOT NULL AND p."gpsSource" <> 'ESTIMATE' ORDER BY p.id LIMIT 1`, [ADMIN]));
  expect(placed.rows.length).toBe(1);
  const others = await withDb((c) => c.query(`SELECT p.id, p.lat, p.lng, p."gpsSource", p.caption ${mine} AND p.id <> $2 ORDER BY p.id LIMIT 2`, [ADMIN, placed.rows[0].id]));
  expect(others.rows.length).toBe(2);
  const rows = { rows: [...others.rows, ...placed.rows] };
  const [a, b, c3] = rows.rows.map((r) => r.id as string);
  const unplace = (ids: string[]) => withDb((c) => c.query(`UPDATE "Photo" SET lat = NULL, lng = NULL, "gpsSource" = NULL WHERE id = ANY($1)`, [ids]));
  const where = async (id: string) => (await withDb((c) => c.query('SELECT lat, "gpsSource" FROM "Photo" WHERE id = $1', [id]))).rows[0] as { lat: number | null; gpsSource: string | null };
  await unplace([a, b]);
  await withDb((c) => c.query(`UPDATE "Photo" SET caption = 'qqplaceword' WHERE id = $1`, [c3]));

  try {
    // Reached from the trip's map.
    await page.goto("/trips/acadia/map");
    await page.getByTestId("open-place").click();
    await expect(page).toHaveURL(/\/trips\/acadia\/place$/);
    await expect(page.getByTestId("place-show-unplaced")).toHaveAttribute("aria-current", "page");
    const tile = (id: string) => page.locator(`[data-photo="${id}"]`);
    await expect(tile(a)).toContainText("No place");
    await expect(tile(b)).toBeVisible();
    // Only what has no place is offered here.
    await expect(tile(c3)).toHaveCount(0);

    // The map is on screen while the photographs are chosen, and says what to do next.
    const map = page.locator("[data-testid=place-map] .maplibregl-canvas");
    await expect(map).toBeInViewport({ timeout: 30_000 });
    await tile(a).click();
    await tile(b).click();
    await expect(tile(a)).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("place-bar")).toContainText("2 chosen");
    await page.screenshot({ path: "test-results/place-phone.png" });
    // Nothing is pushed off the side of the phone: the page is exactly as wide as the screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

    // A tap puts a pin down, and nothing is saved until "Put them here".
    const box = (await map.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.getByTestId("put-here")).toBeVisible();
    expect((await where(a)).gpsSource).toBeNull();
    await page.mouse.click(box.x + box.width / 3, box.y + box.height / 2);
    await page.getByTestId("put-here").click();
    await expect(page.getByTestId("place-notice")).toContainText("2 photos placed");
    await expect.poll(async () => (await where(a)).gpsSource).toBe("MANUAL");
    expect((await where(b)).lat).not.toBeNull();
    await expect(tile(a)).toContainText("Placed");
    await page.screenshot({ path: "test-results/place-phone-placed.png" });

    // Undo puts them back exactly as they were: no place at all.
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByTestId("place-notice")).toContainText("Undone");
    await expect.poll(async () => (await where(a)).lat).toBeNull();
    expect((await where(b)).gpsSource).toBeNull();
    await expect(tile(a)).toContainText("No place");

    // A whole day is chosen at once.
    await page.getByTestId("choose-day").first().click();
    await expect(page.getByTestId("place-bar")).toContainText("chosen");

    // Everything, placed or not, when something already on the map is in the wrong spot; and the search narrows it.
    await page.getByTestId("place-show-all").click();
    await expect(page).toHaveURL(/show=all/);
    await expect(tile(c3)).toBeVisible();
    await page.goto("/trips/acadia/place?show=all&q=qqplaceword");
    await expect(tile(c3)).toBeVisible();
    await expect(page.locator("[data-photo]")).toHaveCount(1);
  } finally {
    for (const r of rows.rows) {
      await withDb((c) => c.query(`UPDATE "Photo" SET lat = $2, lng = $3, "gpsSource" = $4, caption = $5 WHERE id = $1`, [r.id, r.lat, r.lng, r.gpsSource, r.caption]));
    }
  }
});

test("the placing screen is for members, and the old address from a trip goes to it", async ({ browser, context, page }) => {
  const anon = await browser.newContext();
  try {
    const stranger = await anon.newPage();
    await stranger.goto("/trips/acadia/place");
    await expect(stranger).toHaveURL(/\/auth\/signin/);
  } finally {
    await anon.close();
  }
  await signIn(context, ADMIN);
  await page.goto("/place?trip=acadia");
  await expect(page).toHaveURL(/\/trips\/acadia\/place$/);
});

test("a timeline can run newest first, and remembers that choice on this device", async ({ context, page }) => {
  await signIn(context, ADMIN);
  const dayKeys = async () => (await page.locator("section[id^='day-']").evaluateAll((els) => els.map((e) => e.id.replace(/^day-/, "")))).filter((k) => k !== "undated");

  await page.goto("/trips/acadia");
  await expect(page.getByTestId("timeline-order-oldest")).toHaveAttribute("aria-current", "true");
  const oldest = await dayKeys();
  expect(oldest.length).toBeGreaterThan(1);
  expect([...oldest].sort()).toEqual(oldest);

  await page.getByTestId("timeline-order-newest").click();
  await expect(page).toHaveURL(/order=newest/);
  await expect(page.getByTestId("timeline-order-newest")).toHaveAttribute("aria-current", "true");
  const newest = await dayKeys();
  expect(newest).toEqual([...oldest].reverse());

  // Kept for next time, without anything in the address.
  await page.goto("/trips/acadia");
  await expect(page.getByTestId("timeline-order-newest")).toHaveAttribute("aria-current", "true");
  expect(await dayKeys()).toEqual(newest);

  // And the album-wide timeline follows the same choice.
  await page.goto("/timeline");
  await expect(page.getByTestId("timeline-order-newest")).toHaveAttribute("aria-current", "true");
});

test("the activities list, the photos grids and the trips list can each be put in date order, either way round", async ({ context, page }) => {
  await signIn(context, ADMIN);
  const trip = (await withDb((c) => c.query(`SELECT id, "startDate" FROM "Trip" WHERE slug = 'acadia'`))).rows[0] as { id: string; startDate: Date };
  // A second outing a day later, so there is an order to reverse.
  const extra = `act-${randomUUID()}`;
  const next = new Date(new Date(trip.startDate).getTime() + 3 * 86_400_000 + 14 * 3_600_000);
  await withDb((c) => c.query(`INSERT INTO "Activity" (id, "tripId", title, type, "startTime", "endTime", "updatedAt") VALUES ($1, $2, 'Zz later outing', 'HIKE', $3, $4, now())`, [extra, trip.id, next, new Date(next.getTime() + 3_600_000)]));
  const ids = (loc: Locator) => loc.evaluateAll((els) => els.map((e) => (e.getAttribute("src") ?? "").split("/api/photos/")[1]?.split("/")[0]).filter(Boolean));

  try {
    // Activities: the order they happened in, or the latest first.
    await page.goto("/trips/acadia/activities");
    const titles = () => page.locator("h3").allTextContents();
    await expect(page.getByTestId("activities-order-oldest")).toHaveAttribute("aria-current", "true");
    const oldest = await titles();
    expect(oldest.at(-1)).toBe("Zz later outing");
    await page.getByTestId("activities-order-newest").click();
    await expect(page).toHaveURL(/order=newest/);
    expect(await titles()).toEqual([...oldest].reverse());

    // A trip's photos by date, latest first, which is the database's own answer to "latest first".
    await page.goto("/trips/acadia/photos");
    await expect(page.getByTestId("photos-order-favorites")).toHaveAttribute("aria-current", "true");
    await page.getByTestId("photos-order-newest").click();
    await expect(page).toHaveURL(/order=newest/);
    const expected = (await withDb((c) => c.query(`SELECT id FROM "Photo" WHERE "tripId" = $1 AND "trashedAt" IS NULL AND status IN ('READY','PENDING','PROCESSING','FAILED') ORDER BY "takenAt" DESC NULLS LAST, "createdAt" DESC, id DESC`, [trip.id]))).rows.map((r) => r.id as string);
    await expect.poll(async () => (await ids(page.locator("li.tile-lazy img[src*='/api/photos/']"))).slice(0, 3)).toEqual(expected.slice(0, 3));
    // Remembered for the next grid, a collection's included.
    const col = (await withDb((c) => c.query(`SELECT slug FROM "Collection" ORDER BY "createdAt" LIMIT 1`))).rows[0].slug as string;
    await page.goto(`/collections/${col}/photos`);
    await expect(page.getByTestId("photos-order-newest")).toHaveAttribute("aria-current", "true");

    // Trips: favorites first by default, or strictly by date either way.
    await page.goto("/");
    await expect(page.getByTestId("trips-order-favorites")).toHaveAttribute("aria-current", "true");
    await page.getByTestId("trips-order-oldest").click();
    await expect(page).toHaveURL(/order=oldest/);
    const earliest = (await withDb((c) => c.query(`SELECT title FROM "Trip" ORDER BY "startDate" ASC, id ASC LIMIT 1`))).rows[0].title as string;
    // A card's title is a heading holding the card's link (the link is stretched over the card, the heart beside it).
    await expect(page.locator("h3 > a[href^='/trips/']").first()).toHaveText(earliest);
  } finally {
    await withDb((c) => c.query(`DELETE FROM "Activity" WHERE id = $1`, [extra]));
  }
});

test("a collection arranged by hand opens in its saved order, for its owner and on its shared link", async ({ browser, context, page }) => {
  await signIn(context, ADMIN);
  const slug = `arranged-${randomUUID().slice(0, 8)}`;
  const token = `arranged-${randomUUID()}`;
  const photos = (await withDb((c) => c.query(`SELECT p.id FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId" WHERE t.slug = 'acadia' AND p.status = 'READY' AND p."trashedAt" IS NULL AND p.kind = 'PHOTO' ORDER BY p."takenAt" ASC NULLS LAST, p.id LIMIT 3`))).rows.map((r) => r.id as string);
  expect(photos).toHaveLength(3);
  const col = (await withDb((c) => c.query(`INSERT INTO "Collection" (id, slug, title, "createdById", visibility, "shareToken", "updatedAt") VALUES (md5(random()::text), $1, 'Arranged by hand', (SELECT id FROM "User" WHERE email = $2), 'LINK', $3, now()) RETURNING id`, [slug, ADMIN, token]))).rows[0].id as string;
  const ids = (loc: Locator) => loc.evaluateAll((els) => els.map((e) => (e.getAttribute("src") ?? "").split("/api/photos/")[1]?.split("/")[0]).filter(Boolean));
  const grid = (p: Page) => ids(p.locator("li.tile-lazy img[src*='/api/photos/']"));
  const anon = await browser.newContext();
  try {
    for (const [position, id] of photos.entries()) {
      await withDb((c) => c.query(`INSERT INTO "CollectionItem" (id, "collectionId", "photoId", position, "addedById", "createdAt") VALUES (md5(random()::text), $1, $2, $3, (SELECT id FROM "User" WHERE email = $4), now())`, [col, id, position, ADMIN]));
    }
    // Viewed newest first, Arrange still starts from the order the collection is kept in.
    await page.goto(`/collections/${slug}/photos?order=newest`);
    await page.getByRole("button", { name: "Arrange" }).click();
    const arrange = page.getByRole("list", { name: "Arrange photos" });
    await expect.poll(() => ids(arrange.locator("img"))).toEqual(photos);
    await arrange.getByRole("listitem").first().getByRole("button", { name: /later$/ }).click();
    await page.getByRole("button", { name: "Save order" }).click();
    const saved = [photos[1], photos[0], photos[2]];
    await expect(page).toHaveURL(/order=arranged/);
    await expect(page.getByTestId("photos-order-arranged")).toHaveAttribute("aria-current", "true");
    await expect.poll(() => grid(page)).toEqual(saved);

    // Opened again with no order asked for, it is the saved order, even with this device set on "Newest first" from
    // other grids.
    await context.addCookies([{ name: "photos-order", value: "newest", url: new URL(page.url()).origin }]);
    await page.goto(`/collections/${slug}/photos`);
    await expect(page.getByTestId("photos-order-arranged")).toHaveAttribute("aria-current", "true");
    await expect.poll(() => grid(page)).toEqual(saved);

    // And so for somebody holding the link, who has no order to choose.
    const theirs = await anon.newPage();
    await theirs.goto(`/share/c/${token}`);
    // A first visit loads the page again once the link's cookie is kept; read the grid of the album, not the placeholder.
    await expect(theirs.getByText("Shared with you")).toBeVisible();
    await expect.poll(() => grid(theirs), { timeout: 20_000 }).toEqual(saved);
  } finally {
    await anon.close();
    await withDb((c) => c.query(`DELETE FROM "Collection" WHERE id = $1`, [col]));
  }
});

test("the phone menu reaches the account page, and scrolls to Sign out on a short screen", async ({ context, page }) => {
  await signIn(context, ADMIN);
  // A phone on its side: far shorter than an admin's list of places to go.
  await page.setViewportSize({ width: 740, height: 340 });
  await page.goto("/");
  await page.getByTestId("nav-menu").click();
  const panel = page.locator("#mobile-nav-panel");
  // The panel scrolls itself (#110), since the sticky header stays put however the page is scrolled.
  const signOut = panel.getByRole("button", { name: "Sign out" });
  await expect(signOut).not.toBeInViewport();
  await panel.hover();
  await page.mouse.wheel(0, 2000);
  await expect.poll(() => panel.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect(signOut).toBeInViewport();
  // Escape closes it, as it does the laptop's More menu.
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await page.getByTestId("nav-menu").click();
  // And the account page is a press away on a phone too (#109).
  await panel.getByTestId("mobile-account").click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(panel).toHaveCount(0);
  // On a small phone Search, Help and the Menu button are all in the bar, in words, and nothing scrolls sideways.
  await page.setViewportSize({ width: 360, height: 740 });
  await expect(page.getByTestId("nav-search")).toBeInViewport();
  await expect(page.getByTestId("nav-help")).toBeInViewport();
  await expect(page.getByTestId("nav-menu")).toHaveText(/Menu/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await page.setViewportSize({ width: 1280, height: 720 });
});

test("a selection added to a collection shows its chip at once, and Enter waits for the search it was pressed on", async ({ context, page }) => {
  await signIn(context, ADMIN);
  const tag = randomUUID().slice(0, 8);
  const title = `Chip check ${tag}`;
  const admin = (await withDb((c) => c.query(`SELECT id FROM "User" WHERE email = $1`, [ADMIN]))).rows[0].id as string;
  const collectionId = `col-${tag}`;
  await withDb((c) => c.query(`INSERT INTO "Collection" (id, slug, title, "createdById", "updatedAt") VALUES ($1, $2, $3, $4, now())`, [collectionId, `chip-check-${tag}`, title, admin]));
  try {
    await page.goto("/trips/acadia/photos");
    const tile = page.locator("li.tile-lazy").first();
    await expect(tile).toBeVisible();
    await page.getByRole("button", { name: "Select photos" }).click();
    await tile.locator("button").first().click();

    // The search answers slowly. Enter pressed straight after typing must not pick from the list that was there
    // before (the recent ones), and once the answer to what was typed arrives, that Enter is carried out on it (#129).
    await page.route("**/api/containers?*", async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    const picker = page.getByLabel("Add to collection…");
    await picker.fill(title);
    await picker.press("Enter");
    await expect(picker).toHaveAttribute("aria-expanded", "true");
    await expect(picker).not.toHaveAttribute("aria-activedescendant", /.+/);
    await expect(picker).toHaveAttribute("aria-expanded", "false", { timeout: 10_000 });
    await expect(picker).toHaveValue(title);
    await page.unroute("**/api/containers?*");

    // No reload: the tile carries the new collection's chip as soon as the action is done (#111).
    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(tile.locator(`[aria-label*="${title}"]`)).toBeVisible();
  } finally {
    await withDb((c) => c.query(`DELETE FROM "Collection" WHERE id = $1`, [collectionId]));
  }
});

test.describe("Google Photos picker: one press, phones, lost tabs, paging, expiry and revocation (#10, #24, #26, #27)", () => {
  const MOCK = "http://127.0.0.1:3201/google-picker/_test";
  const mock = (config: Record<string, unknown>) => fetch(`${MOCK}/config`, { method: "POST", body: JSON.stringify(config) });
  const pickerRows = (prefix: string) => withDb((c) => c.query(`SELECT "sourceId", status, kind FROM "Photo" WHERE "sourceKind" = 'GOOGLE_PICKER' AND "sourceId" LIKE $1 ORDER BY "sourceId"`, [`${prefix}-%`])).then((r) => r.rows);

  /** Signed in with Google connected (an earlier test disconnects it), on the upload page, ready to pick. */
  async function readyToPick(context: import("@playwright/test").BrowserContext, page: Page) {
    await signIn(context, ADMIN);
    await page.goto("/upload");
    const picker = page.getByTestId("google-picker");
    const connect = picker.getByRole("link", { name: /Connect (Google Photos|again)/ });
    if (await connect.isVisible()) {
      await connect.click();
      await page.waitForURL("**/upload?google=connected");
    }
    await expect(picker.getByRole("button", { name: "Pick from Google Photos" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    return picker;
  }

  test.beforeEach(async () => {
    await fetch(`${MOCK}/reset`);
  });
  test.afterAll(async () => {
    await fetch(`${MOCK}/reset`);
  });

  test("on a computer one press opens Google's page in a new tab, and every page of what was picked arrives, each with the right download", async ({ context, page }) => {
    await mock({ itemPrefix: "gp-one", pageSize: 2 });
    const picker = await readyToPick(context, page);
    // No second link to press: the tab opens from the first press itself.
    const [tab] = await Promise.all([context.waitForEvent("page"), picker.getByRole("button", { name: "Pick from Google Photos" }).click()]);
    await expect(tab.getByText("Mock Google Photos picker")).toBeVisible();
    // Only now does the page talk about the other tab, and it still offers a way back to it.
    await expect(picker.getByText("Google Photos is open in another tab")).toBeVisible();
    await expect(picker.getByRole("link", { name: "Open Google Photos again" })).toBeVisible();
    await tab.close();
    await page.waitForURL(/\/review\?ids=.*google=1/, { timeout: 120_000 });
    // Three items over two pages: the second page was asked for and its item came in too.
    expect(await pickerRows("gp-one")).toEqual([
      { sourceId: "gp-one-1", status: "READY", kind: "PHOTO" },
      { sourceId: "gp-one-2", status: "READY", kind: "PHOTO" },
      { sourceId: "gp-one-3", status: "READY", kind: "VIDEO" },
    ]);
    const log = (await (await fetch(`${MOCK}/log`)).json()) as { pages: { pageToken: string | null }[]; downloads: { name: string; mode: string }[] };
    expect(log.pages.map((p) => p.pageToken)).toEqual([null, "page-2"]);
    // Photos fetched with =d and the clip with =dv; the stand-in refuses the other way round.
    expect(log.downloads.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: "clip.mp4", mode: "dv" },
      { name: "photo-no-exif.jpg", mode: "d" },
      { name: "photo-with-gps.jpg", mode: "d" },
    ]);
  });

  test("a tab lost while copying still ends on the review screen", async ({ context, page }) => {
    await mock({ itemPrefix: "gp-lost" });
    const picker = await readyToPick(context, page);
    const [tab] = await Promise.all([context.waitForEvent("page"), picker.getByRole("button", { name: "Pick from Google Photos" }).click()]);
    await expect(tab.getByText("Mock Google Photos picker")).toBeVisible();
    await tab.close();
    await expect(picker.getByRole("status")).toContainText("Copying 3 items", { timeout: 30_000 });
    // The phone throws the tab away mid-copy; coming back to it loads the page afresh.
    await page.reload();
    await page.waitForURL(/\/review\?ids=.*google=1/, { timeout: 120_000 });
    await expect(page.getByRole("heading", { name: "Review what you picked" })).toBeVisible();
    expect((await pickerRows("gp-lost")).map((r) => r.status)).toEqual(["READY", "READY", "READY"]);
  });

  test("a session that runs out before anything is picked says so instead of watching for ever", async ({ context, page }) => {
    await mock({ itemPrefix: "gp-late", autoPick: false, sessionSeconds: 4 });
    const picker = await readyToPick(context, page);
    const [tab] = await Promise.all([context.waitForEvent("page"), picker.getByRole("button", { name: "Pick from Google Photos" }).click()]);
    await expect(tab.getByText("Choose some photos")).toBeVisible();
    await expect(picker.getByRole("alert")).toContainText("That picking session has ended; start again.", { timeout: 30_000 });
    await tab.close();
    await expect(picker.getByRole("button", { name: "Try again" })).toBeVisible();
    expect(await pickerRows("gp-late")).toEqual([]);
  });

  test("Google forgetting the grant while picking asks the member to connect again, and connecting again works", async ({ context, page }) => {
    await mock({ itemPrefix: "gp-gone", autoPick: false });
    const picker = await readyToPick(context, page);
    const [tab] = await Promise.all([context.waitForEvent("page"), picker.getByRole("button", { name: "Pick from Google Photos" }).click()]);
    await expect(picker.getByText("Google Photos is open in another tab")).toBeVisible();
    await mock({ revoked: true });
    await expect(picker.getByRole("alert")).toContainText("Google Photos needs to be connected again.", { timeout: 30_000 });
    await tab.close();
    expect((await withDb((c) => c.query('SELECT "needsReconnect" FROM "GoogleAccount"'))).rows).toEqual([{ needsReconnect: true }]);
    await mock({ revoked: false });
    await picker.getByRole("link", { name: "Connect again" }).click();
    await page.waitForURL("**/upload?google=connected");
    await expect(page.getByTestId("google-picker").getByRole("button", { name: "Pick from Google Photos" })).toBeVisible();
    expect((await withDb((c) => c.query('SELECT "needsReconnect" FROM "GoogleAccount"'))).rows).toEqual([{ needsReconnect: false }]);
  });

  test.describe("on a phone", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test("one press goes to Google's page in the same tab, and coming back carries on to the review screen", async ({ context, page }) => {
      await mock({ itemPrefix: "gp-phone" });
      const picker = await readyToPick(context, page);
      let opened = 0;
      context.on("page", () => { opened++; });
      await picker.getByRole("button", { name: "Pick from Google Photos" }).click();
      await page.waitForURL(/\/google-picker\/pick\//);
      await expect(page.getByText("Mock Google Photos picker")).toBeVisible();
      expect(opened).toBe(0);
      // Back to the album, as the member would with the back button.
      await page.goBack();
      await page.waitForURL(/\/review\?ids=.*google=1/, { timeout: 120_000 });
      expect((await pickerRows("gp-phone")).map((r) => r.status)).toEqual(["READY", "READY", "READY"]);
    });
  });
});
