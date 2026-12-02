import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import type { Viewer } from "@/lib/auth/viewer";
import { resetTestDb } from "../helpers/reset";

const who = vi.hoisted(() => ({ viewer: null as unknown as Viewer }));
vi.mock("@/lib/auth/viewer", () => ({ getViewer: async () => who.viewer, requireUserOrThrow: async () => who.viewer.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));

import { GET as info } from "@/app/api/photos/[id]/info/route";
import type { PhotoInfo } from "@/app/api/photos/[id]/info/route";
import { matcherFor, memberTextCount, memberTextMentioning, taggedPhotoIds } from "@/lib/people/forget";
import { forgetPerson } from "@/lib/people/forget-person";
import type { LeftoverItems } from "@/lib/people/forget";
import { MemberTextList } from "@/components/people/MemberTextList";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const anon: Viewer = { kind: "anonymous", user: null, shareTokens: new Map() };
const panel = async (id: string, query = "") => (await (await info(new Request(`http://album.test/api/photos/${id}/info${query}`), { params: Promise.resolve({ id }) })).json()) as PhotoInfo;

describe("family comments stay in the family", () => {
  let member: Viewer, userId: string, photoId: string;

  beforeEach(async () => {
    await resetTestDb();
    userId = (await db.user.create({ data: { email: "dana@example.com", name: "Dana", role: "ADMIN" } })).id;
    member = { kind: "user", user: { id: userId, email: "dana@example.com", name: "Dana", role: "ADMIN" }, shareTokens: new Map() };
    const trip = await db.trip.create({ data: { slug: "open", title: "Open", visibility: "PUBLIC", startDate: new Date("2025-03-01"), endDate: new Date("2025-03-03"), createdById: userId } });
    photoId = (await db.photo.create({ data: { uploaderId: userId, tripId: trip.id, originalName: "x.jpg", mimeType: "image/jpeg", storageKey: "k", originalPath: "k/o.jpg", sizeBytes: 1, status: "READY", takenAt: new Date("2025-03-02T12:00:00Z") } })).id;
    await db.photoComment.create({ data: { photoId, authorId: userId, body: "That's Zebulon Quince in the hat" } });
  });

  it("offers the lightbox's comments to a member, and never to a visitor or on a share page", async () => {
    who.viewer = member;
    expect((await panel(photoId)).comments).toBe(true);
    // A member previewing a share page sees what its visitors see.
    expect((await panel(photoId, "?view=share")).comments).toBe(false);
    who.viewer = anon;
    const body = await panel(photoId);
    expect(body.comments).toBe(false);
    expect(JSON.stringify(body)).not.toMatch(/Zebulon|hat/);
  });

  it("is read nowhere but the members-only places that show it", () => {
    // Share pages, public pages, search, link previews, the slideshow, the helper, the app's other routes: none of
    // them may read the table. A new reader has to be added here on purpose, after checking it is members only.
    const allowed = new Set([
      "src/lib/comments/comments.ts",
      "src/app/api/v1/album/photos/[id]/comments/route.ts",
      "src/app/api/v1/album/photos/[id]/comments/[commentId]/route.ts",
      "src/components/photos/PhotoComments.tsx",
      "src/components/photos/LightboxInfo.tsx",
      "src/app/photos/[id]/page.tsx",
      "src/app/api/photos/[id]/info/route.ts",
      // Listing what still names a forgotten person, to members, and handing over a removed member's.
      "src/lib/people/forget.ts",
      "src/app/people/forgotten/page.tsx",
      "src/lib/auth/remove-member.ts",
      // A member's download of their own things: only the comments they wrote themselves.
      "src/lib/account/export.ts",
    ]);
    const root = process.cwd();
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) {
          if (name !== "generated") walk(p);
        } else if (/\.(ts|tsx)$/.test(name) && /photoComment|PhotoComment|lib\/comments/.test(readFileSync(p, "utf8"))) found.push(relative(root, p));
      }
    };
    walk(join(root, "src"));
    expect(found.filter((f) => !allowed.has(f))).toEqual([]);
  });

  it("lists a comment that names somebody being forgotten, for its writer to see to, and keeps it as written", async () => {
    const zeb = await db.person.create({ data: { name: "Zebulon Quince", createdById: userId } });
    await db.face.create({ data: { photoId, personId: zeb.id, status: "CONFIRMED", box: [0.1, 0.1, 0.2, 0.2], confidence: 0 } });
    const other = (await db.photo.create({ data: { uploaderId: userId, originalName: "y.jpg", mimeType: "image/jpeg", storageKey: "y", originalPath: "y/o.jpg", sizeBytes: 1, status: "READY" } })).id;
    // Away from their photographs too, as a caption there would be; one that names nobody is not listed.
    // Written a minute apart, after everything above, so the order read back below does not hang on the clock's grain.
    const soon = (minutes: number) => new Date(Date.now() + minutes * 60_000);
    await db.photoComment.create({ data: { photoId: other, authorId: userId, body: "Zebulon would have loved this", createdAt: soon(1) } });
    await db.photoComment.create({ data: { photoId: other, authorId: userId, body: "A lovely day at the lake", createdAt: soon(2) } });
    const found = await memberTextMentioning(await matcherFor(zeb), await taggedPhotoIds(zeb.id), zeb.id);
    expect(found.comments?.map((c) => c.photoId).sort()).toEqual([photoId, other].sort());
    expect(memberTextCount(found)).toBeGreaterThan(0);
    expect(renderToStaticMarkup(createElement(MemberTextList, { text: found }))).toContain(`/photos/${photoId}`);

    await forgetPerson(zeb.id, { keepName: false, byUserId: userId });
    expect((await db.photoComment.findMany({ orderBy: { createdAt: "asc" } })).map((c) => c.body)).toEqual(["That's Zebulon Quince in the hat", "Zebulon would have loved this", "A lovely day at the lake"]);
    const [left] = await db.forgetLeftover.findMany();
    const items = left.items as Partial<LeftoverItems>;
    expect(items.comments?.map((c) => c.photoId).sort()).toEqual([photoId, other].sort());
    // Ids only: the list keeps no words.
    expect(JSON.stringify(left.items)).not.toMatch(/Zebulon|Quince|hat/);
  });
});
