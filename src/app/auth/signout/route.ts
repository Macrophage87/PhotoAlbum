import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { destroySession } from "@/lib/auth/session";
import { isSameOriginRequest } from "@/lib/auth/same-origin";

export async function POST(request: Request) {
  // Another site's auto-submitting form must not sign a member out: its request is turned away with the cookie kept.
  // A member whose page came from an old tab or another address gets words and a way on, not a bare "Forbidden".
  if (!isSameOriginRequest(request.headers, env().APP_URL)) return notSignedOut();
  await destroySession();
  // The front page says so, so nobody wonders why the family's trips have gone.
  return NextResponse.redirect(new URL("/?notice=signed-out", env().APP_URL), { status: 303 });
}

function notSignedOut(): Response {
  const album = new URL("/", env().APP_URL).toString();
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Not signed out</title></head><body style="font-family:system-ui,sans-serif;font-size:18px;line-height:1.5;max-width:32rem;margin:3rem auto;padding:0 1rem"><main><h1 style="font-size:1.5rem">You are still signed in</h1><p>Signing out did not work from that page. Open the album again and sign out from there.</p><p><a href="${album}">Go to the album</a></p></main></body></html>`;
  return new Response(html, { status: 403, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}
