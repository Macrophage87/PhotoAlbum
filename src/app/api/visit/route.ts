import { z } from "zod";
import { getViewer } from "@/lib/auth/viewer";
import { recordVisit } from "@/lib/visits/record";
import { isSameOriginRequest } from "@/lib/auth/same-origin";
import { forwardedClient } from "@/lib/auth/client-address";
import { RateLimiter } from "@/lib/auth/rate-limit";
import { env } from "@/lib/env";

const body = z.object({
  path: z.string().min(1).max(512).startsWith("/"),
  ref: z.string().max(2048).nullish(),
});

/**
 * How many pages one caller may report: a person reading the album opens a few a minute at most. Past it nothing
 * more is written down for them, so a script cannot fill the table or the Admin page's figures. Callers with no
 * address from the proxy share one bucket.
 */
const perMinute = new RateLimiter(30, 60 * 1000);
const perDay = new RateLimiter(600, 24 * 60 * 60 * 1000);

/**
 * Where a page reports that somebody opened it. This is the browser's word rather than the web server's log on
 * purpose: a log counts every crawler, every prefetch and every image, and cannot tell a secret link apart from the
 * trip's own address. What arrives here is a path and a referrer; what is written down is neither (see
 * `lib/visits/record`). Only the album's own pages may report, and only so often.
 *
 * It always answers cheerfully. A visitor whose count did not land should not see an error in their console, and
 * nothing about the album should ever wait on this.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request.headers, env().APP_URL)) return new Response(null, { status: 204 });
  const client = forwardedClient(request.headers) ?? "unknown";
  if (!perMinute.allow(client) || !perDay.allow(client)) return new Response(null, { status: 204 });
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response(null, { status: 204 });
  const viewer = await getViewer();
  await recordVisit({
    path: parsed.data.path,
    ref: parsed.data.ref ?? null,
    headers: request.headers,
    userId: viewer.user?.id ?? null,
    shareKeys: new Set(viewer.shareTokens.keys()),
  }).catch(() => undefined);
  return new Response(null, { status: 204 });
}
