"use client";

import { useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import type { PhotoComments as Comments, PhotoCommentView } from "@/lib/comments/comments";

/**
 * "Aug 12, 2025": when it was written, not when the photo was taken. In the reader's own zone once the page is
 * running in their browser; the server does not know that zone, so what it sends (and what the browser first draws
 * over it) is the day in UTC, the same on both sides, and the reader's own day replaces it straight after.
 */
function writtenOn(iso: string, local: boolean): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", ...(local ? {} : { timeZone: "UTC" }) });
}

const never = () => () => {};
/** False on the server and for the first draw in the browser, true from then on. */
function useInBrowser(): boolean {
  return useSyncExternalStore(never, () => true, () => false);
}

/** The album said no because nobody is signed in any more (the session ran out, or was signed out elsewhere). */
class SignedOut extends Error {}

async function ask(path: string, init?: RequestInit): Promise<Comments> {
  const res = await fetch(path, { credentials: "same-origin", cache: "no-store", ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  if (res.status === 401) throw new SignedOut("Please sign in again to comment.");
  const body = (await res.json().catch(() => null)) as (Comments & { error?: string }) | null;
  if (!res.ok || !body) throw new Error(body?.error ?? "That did not work. Please try again.");
  return body;
}

/**
 * The family's comments on a photograph — who is in it, a memory of it — with a box to add one, and Edit and Delete
 * on a member's own (an admin's on any). Members only: the photo page shows it to signed-in members, and the
 * lightbox only where the info route says this viewer reads the family's comments, never on a share page.
 * `dark` for the lightbox's black panel.
 */
export function PhotoComments({ photoId, initial, dark = false }: { photoId: string; initial?: Comments; dark?: boolean }) {
  const [data, setData] = useState<Comments | null>(initial ?? null);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  /** Set with the message when the album wants a sign-in: where the link goes, so the member comes back to this page. */
  const [signIn, setSignIn] = useState<string | null>(null);
  /** What just worked, said quietly to a screen reader as well as shown. */
  const [notice, setNotice] = useState("");
  const [pending, start] = useTransition();
  const inBrowser = useInBrowser();
  const draftBox = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const editButtons = useRef(new Map<string, HTMLButtonElement>());
  /**
   * Where the keyboard should be once the list has been drawn again: a comment's Edit button (by its id) after saving
   * or cancelling, or "add" for the box underneath after adding or deleting. Without it the control that was just
   * used is gone from the page and the next Tab starts from the top.
   */
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    const want = focusNext.current;
    if (!want) return;
    const el = want === "add" ? (draftBox.current ?? heading.current) : editButtons.current.get(want);
    // A button still greyed out while the album answers cannot take the keyboard: wait for the next draw.
    if (!el || (el as HTMLButtonElement).disabled) return;
    el.focus();
    focusNext.current = null;
  });
  const base = `/api/v1/album/photos/${encodeURIComponent(photoId)}/comments`;

  useEffect(() => {
    if (initial) return;
    let live = true;
    ask(base)
      .then((d) => { if (live) setData(d); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [base, initial]);

  const run = (fn: () => Promise<Comments>, done: string, focus: string, after?: () => void) =>
    start(async () => {
      setMessage(null);
      setSignIn(null);
      setNotice("");
      try {
        setData(await fn());
        after?.();
        focusNext.current = focus;
        setNotice(done);
      } catch (err) {
        setMessage(err instanceof Error ? err.message : "That did not work. Please try again.");
        if (err instanceof SignedOut) setSignIn(`/auth/signin?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
      }
    });

  const muted = dark ? "text-white/60" : "text-muted";
  const field = dark
    ? "w-full rounded px-2 py-1.5 bg-white text-black [color-scheme:light] text-sm"
    : "w-full px-3 py-2 rounded-theme border border-border bg-surface text-text placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-ring text-sm";
  const primary = dark ? "px-2 py-1 rounded bg-white text-black text-xs font-medium disabled:opacity-60" : "px-3 py-1.5 rounded-theme bg-primary text-primary-fg text-sm font-medium hover:opacity-90 disabled:opacity-60";
  const plain = dark ? "text-xs underline underline-offset-2 text-white/70 hover:text-white disabled:opacity-60" : "text-sm underline underline-offset-2 text-muted hover:text-text disabled:opacity-60";

  if (failed) return null;

  const one = (c: PhotoCommentView) => (
    <li key={c.id} className="space-y-1" data-testid="photo-comment">
      <p className={`text-xs ${muted}`}>
        <span className={dark ? "font-medium text-white/85" : "font-medium text-text"}>{c.author}</span> · <time dateTime={c.createdAt}>{writtenOn(c.createdAt, inBrowser)}</time>
        {c.editedAt ? " · edited" : ""}
      </p>
      {editing?.id === c.id ? (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); run(() => ask(`${base}/${c.id}`, { method: "POST", body: JSON.stringify({ body: editing.body }) }), "Comment saved.", c.id, () => setEditing(null)); }}>
          {/* The keyboard goes into the box that Edit opened; it is what the member asked for. */}
          <textarea autoFocus aria-label="Change your comment" rows={3} maxLength={2000} value={editing.body} onChange={(e) => setEditing({ id: c.id, body: e.target.value })} className={field} />
          <div className="flex gap-3 items-center">
            <button type="submit" disabled={pending || !editing.body.trim()} className={primary}>Save comment</button>
            <button type="button" disabled={pending} onClick={() => { focusNext.current = c.id; setEditing(null); }} className={plain}>Cancel</button>
          </div>
        </form>
      ) : (
        <p className={`whitespace-pre-line break-words ${dark ? "text-white/90" : ""}`}>{c.body}</p>
      )}
      {c.canChange && editing?.id !== c.id && (
        <div className="flex gap-3">
          <button type="button" ref={(el) => { if (el) editButtons.current.set(c.id, el); else editButtons.current.delete(c.id); }} disabled={pending} onClick={() => { setMessage(null); setSignIn(null); setNotice(""); setEditing({ id: c.id, body: c.body }); }} className={plain}>Edit</button>
          <button type="button" disabled={pending} onClick={() => { if (window.confirm("Delete this comment? This cannot be undone.")) run(() => ask(`${base}/${c.id}`, { method: "DELETE" }), "Comment deleted.", "add"); }} className={plain}>Delete</button>
        </div>
      )}
    </li>
  );

  return (
    <section className={`space-y-3 ${dark ? "text-sm" : ""}`} data-testid="photo-comments" aria-label="Family comments">
      <div>
        <h2 ref={heading} tabIndex={-1} className={dark ? "text-white/60 text-xs uppercase tracking-wide" : "font-medium"}>Family comments</h2>
        <p className={`text-xs ${muted} mt-0.5`}>Say who is in it, or share a memory. Only signed-in family members see these: never visitors, share links or the AI helper.</p>
      </div>
      {!data ? (
        <p className={`text-xs ${muted}`} aria-busy="true">Loading comments…</p>
      ) : (
        <>
          {data.comments.length ? <ul className="space-y-3">{data.comments.map(one)}</ul> : <p className={`text-xs ${muted}`}>No comments yet.</p>}
          {data.canAdd ? (
            <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); run(() => ask(base, { method: "POST", body: JSON.stringify({ body: draft }) }), "Comment added.", "add", () => setDraft("")); }}>
              <textarea ref={draftBox} aria-label="Write a comment" rows={2} maxLength={2000} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="That's Aunt Rose on the left…" className={field} />
              <button type="submit" disabled={pending || !draft.trim()} className={primary}>Add comment</button>
            </form>
          ) : (
            <p className={`text-xs ${muted}`}>This photo is in the trash, so it cannot take new comments until it is restored.</p>
          )}
        </>
      )}
      {/* Always on the page, so a screen reader is already listening when the words arrive. */}
      <p role="status" className={`text-xs ${muted}`} data-testid="photo-comments-status">{notice}</p>
      {message && (
        <p role="alert" className={`text-xs ${dark ? "text-amber-300" : "text-red-700"}`}>
          {message}
          {signIn ? <> <a href={signIn} className="underline underline-offset-2">Sign in</a></> : null}
        </p>
      )}
    </section>
  );
}
