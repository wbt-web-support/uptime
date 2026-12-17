"use client";

import { Layers, Monitor, Smartphone } from "lucide-react";

export type DeviceChoice = "mobile" | "desktop" | "both";

const OPTIONS: { id: DeviceChoice; label: string; note: string; icon: typeof Monitor }[] = [
  { id: "mobile", label: "Mobile", note: "iPhone size, taps", icon: Smartphone },
  { id: "desktop", label: "Desktop", note: "1440 x 900, mouse", icon: Monitor },
  { id: "both", label: "Both", note: "Mobile, then desktop with the same answers", icon: Layers },
];

/** Which device(s) the next tests run on. */
export function DeviceSelector({ value, onChange }: { value: DeviceChoice; onChange: (choice: DeviceChoice) => void }) {
  return (
    <fieldset>
      <legend className="mb-2 text-base font-semibold text-foreground">Test on</legend>
      <div className="grid gap-2 sm:grid-cols-3">
        {OPTIONS.map(({ id, label, note, icon: Icon }) => (
          <label
            key={id}
            className={`flex cursor-pointer items-center gap-3 rounded-lg border-2 px-4 py-3 transition-colors focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 ${
              value === id ? "border-brand bg-brand/10" : "border-border bg-background hover:bg-muted"
            }`}
          >
            <input type="radio" name="test-device" value={id} checked={value === id} onChange={() => onChange(id)} className="sr-only" />
            <Icon className={`h-6 w-6 shrink-0 ${value === id ? "text-brand" : "text-muted-foreground"}`} />
            <span className="min-w-0">
              <span className="block text-base font-semibold text-foreground">{label}</span>
              <span className="block text-xs text-muted-foreground">{note}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
