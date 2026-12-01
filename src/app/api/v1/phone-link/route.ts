import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { redeemPhoneLink } from "@/lib/auth/phone-link";
import { forwardedClient } from "@/lib/auth/client-address";
import { RateLimiter } from "@/lib/auth/rate-limit";
import { phoneConnectedEmail, sendMail } from "@/lib/auth/email";

export const dynamic = "force-dynamic";

/**
 * Tries per client every 10 minutes. A member's phone makes one; this only bounds what a stranger calling it in a
 * loop can cost. Requests with no proxy naming the client share one, looser, bucket.
 */
const perClient = new RateLimiter(20, 10 * 60 * 1000);
const unknownClients = new RateLimiter(60, 10 * 60 * 1000);

/**
 * The last step of connecting the app (see src/lib/auth/phone-link.ts): the code a signed-in member's yes produced,
 * with the secret only the asking app holds, in exchange for that phone's token. Nobody is signed in when this is
 * called; the pair is the proof. Every refusal reads the same, so a caller learns nothing about which half was wrong.
 * The member is emailed each time a phone is connected, so one they did not connect does not go unnoticed.
 */
export async function POST(request: Request) {
  const client = forwardedClient(request.headers);
  if (!(client ? perClient.allow(client) : unknownClients.allow("unknown"))) {
    return Response.json({ error: "Too many tries. Wait a few minutes, then start again from the app." }, { status: 429 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Bad request" }, { status: 400 });
  }
  const { code, verifier } = (body && typeof body === "object" ? body : {}) as { code?: unknown; verifier?: unknown };
  const linked = await redeemPhoneLink(db, code, verifier);
  if (!linked) {
    return Response.json({ error: "That sign-in has expired or was already used. Start again from the app." }, { status: 400 });
  }
  const member = await db.user.findUnique({ where: { id: linked.userId }, select: { email: true } });
  // Never in the phone's way: the answer does not wait for the mail (a mail server that hangs would outlast the app's
  // wait, and the code is already used up), and a mail that fails is logged; the phone is connected all the same.
  if (member) {
    void sendMail(phoneConnectedEmail(member.email, linked.name, new URL("/account", env().APP_URL).toString())).catch((err) =>
      console.warn("[phone-link] could not send the phone-connected email:", err instanceof Error ? err.message : err),
    );
  }
  return Response.json({ token: linked.token, name: linked.name }, { headers: { "cache-control": "no-store" } });
}
