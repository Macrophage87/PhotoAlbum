import { db } from "@/lib/db";
import { unsubscribeGood } from "@/lib/digest/token";

export const dynamic = "force-dynamic";

/**
 * Turns one member's weekly email off, from the address signed for them in it (src/lib/digest/token.ts). Mail programs
 * post here themselves when the reader presses their own Unsubscribe (the List-Unsubscribe header, RFC 8058); the
 * /unsubscribe page's button posts here too, and is sent back to that page to be told it is done. Only a POST does
 * it: a link checker that opens every address in an email must not turn anybody's email off.
 */
export async function POST(request: Request) {
  const q = new URL(request.url).searchParams;
  const userId = q.get("u");
  if (!(await unsubscribeGood(userId, q.get("t")))) return new Response("That link is not one the album made.", { status: 400 });
  await db.user.updateMany({ where: { id: userId! }, data: { weeklyDigest: false } });
  const form = await request.formData().catch(() => null);
  if (form?.get("from") === "page") return new Response(null, { status: 303, headers: { Location: `/unsubscribe?${new URLSearchParams({ done: "1" })}` } });
  return new Response("The weekly email is off.", { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
