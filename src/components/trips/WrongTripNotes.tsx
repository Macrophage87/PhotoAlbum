"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";
import { ContainerPicker, type Container } from "@/components/containers/ContainerPicker";
import { keepOnThisTrip, moveWrongTrip, previewWrongTripMove, undoWrongTripMove } from "@/app/trips/[slug]/mismatch-actions";

/** One question, as the trip page asks it (see lib/trips/mismatch). */
export type WrongTripNote = { key: string; text: string; likely: { id: string; title: string } | null };

type Done = { text: string; undo: string | null; link: { href: string; label: string } | null };

/**
 * "These look like they are from another trip", for whoever arranges the trip: each with a button that moves them
 * there and one that says they belong here. Where no other trip fits, or the member knows better, another trip (or
 * none) is chosen from the list. Moving asks first, saying what goes, what stays and who will see them.
 */
export function WrongTripNotes({ slug, notes }: { slug: string; notes: WrongTripNote[] }) {
  const [pending, start] = useTransition();
  const [done, setDone] = useState<Done | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Container | null>(null);
  const [picked, setPicked] = useState(false); // "no trip" is a real choice, so nothing picked is not the same as none
  const router = useRouter();

  const move = (key: string, target: { id: string; title: string } | null) =>
    start(async () => {
      setProblem(null);
      const lines = await previewWrongTripMove(slug, key, target?.id ?? null);
      if ("error" in lines) return setProblem(lines.error);
      if (!window.confirm(lines.join("\n\n"))) return;
      const r = await moveWrongTrip(slug, key, target?.id ?? null);
      if ("error" in r) return setProblem(r.error);
      const what = [`${r.moved} photo${r.moved === 1 ? "" : "s"}`, ...(r.activities ? [`${r.activities} activit${r.activities === 1 ? "y" : "ies"}`] : []), ...(r.routes ? [`${r.routes} route${r.routes === 1 ? "" : "s"}`] : [])].join(", ");
      setDone({
        text: [`Moved ${what} to ${r.to ? r.to.title : "photos without a trip"}.`, ...r.notes].join(" "),
        undo: r.undo,
        link: r.to ? { href: `/trips/${r.to.slug}`, label: `Open ${r.to.title}` } : { href: "/photos", label: "Open photos without a trip" },
      });
      setChoosing(null);
      router.refresh();
    });

  const keep = (key: string) =>
    start(async () => {
      setProblem(null);
      const r = await keepOnThisTrip(slug, key);
      if ("error" in r) return setProblem(r.error);
      setDone({ text: "Kept on this trip. You will not be asked about them again.", undo: null, link: null });
      router.refresh();
    });

  const undo = (token: string) =>
    start(async () => {
      const r = await undoWrongTripMove(token);
      if ("error" in r) return setProblem(r.error);
      setDone({ text: `Moved ${r.back} photo${r.back === 1 ? "" : "s"} back to this trip.`, undo: null, link: null });
      router.refresh();
    });

  if (!notes.length && !done && !problem) return null;
  return (
    <section aria-labelledby="wrong-trip-heading" id="wrong-trip" className="scroll-mt-4 rounded-theme border border-amber-300 bg-amber-50 p-4 text-amber-950 space-y-3" data-testid="wrong-trip">
      <h2 id="wrong-trip-heading" className="font-semibold text-base">{notes.length ? "Are these on the right trip?" : "Done"}</h2>
      {done && (
        <div role="status" className="space-y-2">
          <p>{done.text}</p>
          <div className="flex flex-wrap gap-2">
            {done.undo && <Button size="sm" variant="secondary" disabled={pending} onClick={() => undo(done.undo!)} data-testid="wrong-trip-undo">Undo</Button>}
            {done.link && <Link href={done.link.href} className="self-center text-primary underline underline-offset-2">{done.link.label}</Link>}
          </div>
        </div>
      )}
      {problem && <p role="alert" className="font-medium">{problem}</p>}
      <ul className="space-y-4">
        {notes.map((n) => (
          <li key={n.key} className="space-y-2" data-testid="wrong-trip-note">
            <p>{n.text}</p>
            <div className="flex flex-wrap gap-2">
              {n.likely && <Button size="sm" disabled={pending} onClick={() => move(n.key, n.likely)}>Move them to {n.likely.title}</Button>}
              <Button size="sm" variant="secondary" disabled={pending} onClick={() => keep(n.key)}>They belong here</Button>
              <Button size="sm" variant="ghost" disabled={pending} aria-expanded={choosing === n.key} onClick={() => { setChoosing(choosing === n.key ? null : n.key); setChosen(null); setPicked(false); }}>
                {n.likely ? "Choose another trip" : "Choose where they go"}
              </Button>
            </div>
            {choosing === n.key && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="w-64 max-w-full">
                  <ContainerPicker kind="trip" value={chosen} onChange={(v) => { setChosen(v); setPicked(true); }} allowNone noneLabel="No trip" placeholder="Type the trip's name…" />
                </div>
                <Button size="sm" disabled={pending || !picked} onClick={() => move(n.key, chosen ? { id: chosen.id, title: chosen.title } : null)}>Move them</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
