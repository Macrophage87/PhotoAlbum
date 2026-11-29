import { z } from "zod";
import { db } from "@/lib/db";
import { getApiViewer } from "@/lib/auth/viewer";
import { bearerToken } from "@/lib/auth/device-token";
import { hashToken } from "@/lib/auth/tokens";
import { listPhones, signOutPhone, type Phone } from "@/lib/auth/phones";

export const dynamic = "force-dynamic";

const signOutSchema = z.object({ id: z.string().min(1).max(200) });

const described = (phones: Phone[]) =>
  phones.map((p) => ({ id: p.id, name: p.name, createdAt: p.createdAt.toISOString(), lastUsedAt: p.lastUsedAt.toISOString(), thisPhone: p.thisPhone }));

/** The phones signed in to the app as this member, as the account page lists them, with the asking one marked. */
export async function GET(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  return Response.json({ phones: described(await listPhones(db, viewer.user.id, bearerToken(request.headers))) });
}

/**
 * Signs one of this member's phones out (`{ id }`), as the account page's button does. Signing out the phone that
 * asks is allowed: the answer says so (`signedOut`), and that phone's token stops working at once.
 */
export async function POST(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = signOutSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Say which phone to sign out." }, { status: 400 });
  const token = bearerToken(request.headers);
  const gone = await signOutPhone(db, viewer.user.id, parsed.data.id);
  const signedOut = gone && token !== null && hashToken(token) === parsed.data.id;
  return Response.json({ signedOut, phones: signedOut ? [] : described(await listPhones(db, viewer.user.id, token)) });
}
