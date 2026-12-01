"use client";

import { useActionState, useState } from "react";
import { Button, FieldError, Input, Label, Select } from "@/components/ui";
import { addPrivatePlaceAction, type PrivatePlaceState } from "@/app/admin/private-places-actions";

/** The Admin page's form for a new hidden area: a name, where it is, and how far round it. */
export function PrivatePlacesForm() {
  const [state, action, pending] = useActionState<PrivatePlaceState, FormData>(addPrivatePlaceAction, { status: "idle" });
  const [where, setWhere] = useState("");
  const [locating, setLocating] = useState<string | null>(null);
  // Standing in the house is the easiest way to say where the house is.
  const here = () => {
    if (!navigator.geolocation) return setLocating("This browser cannot tell where you are. Type the address instead.");
    setLocating("Finding where you are…");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setWhere(`${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`);
        setLocating(null);
      },
      () => setLocating("Your location could not be found. Type the address instead."),
      { enableHighAccuracy: true, timeout: 15000 },
    );
  };
  return (
    <form action={action} className="space-y-4" data-testid="private-place-form">
      <div>
        <Label htmlFor="pp-label">What to call it (only admins see this)</Label>
        <Input id="pp-label" name="label" placeholder="Home" maxLength={60} className="h-12 text-base" />
      </div>
      <div>
        <Label htmlFor="pp-where">Where it is</Label>
        <Input id="pp-where" value={where} onChange={(e) => setWhere(e.target.value)} name="where" required placeholder="12 Elm Street, Springfield   or   44.30, -68.20" className="h-12 text-base" />
        <p className="text-sm text-muted mt-1">An address, or the two numbers from a map pin.</p>
        <Button type="button" variant="secondary" className="mt-2 w-full sm:w-auto min-h-12" onClick={here}>
          Use where I am now
        </Button>
        {locating && <p className="text-sm text-muted mt-1" role="status">{locating}</p>}
      </div>
      <div>
        <Label htmlFor="pp-radius">How far around it to hide</Label>
        <Select id="pp-radius" name="radius" defaultValue="500" className="h-12 text-base">
          <option value="200">200 metres (a few houses)</option>
          <option value="500">500 metres (a few streets)</option>
          <option value="1000">1 kilometre (the neighbourhood)</option>
          <option value="2000">2 kilometres (a small town)</option>
        </Select>
      </div>
      <Button type="submit" disabled={pending} className="w-full sm:w-auto min-h-12">
        {pending ? "Saving…" : "Hide this area from visitors"}
      </Button>
      {state.status === "added" && <p className="text-sm text-emerald-700" role="status">Saved. Visitors no longer see anything inside this area.</p>}
      <FieldError>{state.status === "error" ? state.message : null}</FieldError>
    </form>
  );
}
