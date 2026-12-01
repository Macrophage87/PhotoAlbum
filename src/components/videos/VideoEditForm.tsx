"use client";

import { useActionState } from "react";
import { Button, FieldError, Input, Label } from "@/components/ui";
import type { VideoEditState } from "@/app/videos/actions";

/**
 * Retitle, redate or repoint an embedded YouTube video. A mistake (a link that is not YouTube's) is said beside the
 * form, with what was typed still in it, rather than replacing the page with "Something went wrong".
 */
export function VideoEditForm({ action, title, url, date }: { action: (prev: VideoEditState, fd: FormData) => Promise<VideoEditState>; title: string; url: string; date: string }) {
  const [state, formAction, pending] = useActionState<VideoEditState, FormData>(action, { status: "idle" });
  const typed = state.status === "error" ? state.typed : null;
  return (
    <form action={formAction} className="space-y-4">
      <div>
        <Label htmlFor="title">Title</Label>
        <Input id="title" name="title" required defaultValue={typed?.title ?? title} />
      </div>
      <div>
        <Label htmlFor="url">YouTube link</Label>
        <Input id="url" name="url" required defaultValue={typed?.url ?? url} aria-invalid={state.status === "error" ? true : undefined} aria-describedby={state.status === "error" ? "url-error" : undefined} />
        <FieldError id="url-error">{state.status === "error" ? state.message : null}</FieldError>
        <p className="text-xs text-muted mt-1">Pasting a different video replaces the poster. Deleting this item never touches YouTube.</p>
      </div>
      <div>
        <Label htmlFor="date">Date filmed</Label>
        <Input id="date" name="date" type="date" required defaultValue={typed?.date ?? date} />
      </div>
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save video"}</Button>
      {state.status === "saved" && <p className="text-sm text-emerald-800" role="status">Saved.</p>}
    </form>
  );
}
