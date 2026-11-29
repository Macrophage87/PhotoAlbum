import { z } from "zod";
import { db } from "@/lib/db";
import { getApiViewer } from "@/lib/auth/viewer";
import { setWeeklyDigest } from "@/lib/digest/digest";

export const dynamic = "force-dynamic";

/** Whether the member gets the weekly "what's new" email, for the switch in the app's settings. */
export async function GET(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const me = await db.user.findUnique({ where: { id: viewer.user.id }, select: { weeklyDigest: true } });
  return Response.json({ weeklyDigest: Boolean(me?.weeklyDigest) });
}

const changeSchema = z.object({ weeklyDigest: z.boolean() });

/** Turns it on or off, only ever for the member asking, and answers as GET does. */
export async function POST(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = changeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "That change could not be read." }, { status: 400 });
  await setWeeklyDigest(viewer.user.id, parsed.data.weeklyDigest);
  return Response.json({ weeklyDigest: parsed.data.weeklyDigest });
}
