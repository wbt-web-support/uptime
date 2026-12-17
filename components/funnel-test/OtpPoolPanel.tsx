"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

// Mirrors GET /otp-pool in tester/src/server.ts
export interface OtpPoolStatus {
  numbers: {
    number: string;
    current: boolean;
    inUse: boolean;
    used: number;
    limit: number;
    usedToday: number;
    cooldownMs: number;
    reason: "limit" | "twilio" | "daily" | null;
    blockedAt: string | null;
  }[];
  source: "dashboard" | "env";
  maxSends: number;
  windowMinutes: number;
  dailyCap: number | null;
  liveSubmit: boolean;
}

const REFRESH_MS = 10_000;
const clock = (ms: number) => {
  const s = Math.ceil(ms / 1000);
  const h = Math.floor(s / 3600);
  return h > 0 ? `${h}h ${Math.floor((s % 3600) / 60)}m` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

type PoolNumber = OtpPoolStatus["numbers"][number];
function describe(n: PoolNumber, left: number): { text: string; className: string } {
  const red = "text-red-600 dark:text-red-400";
  const amber = "text-amber-700 dark:text-amber-400";
  if (n.blockedAt) return { text: "Blocked by Twilio", className: red };
  if (left > 0) {
    const why = n.reason === "twilio" ? "Twilio limit" : n.reason === "daily" ? "Daily cap" : "Limit reached";
    return { text: `${why} - free in ${clock(left)}`, className: amber };
  }
  if (n.inUse) return { text: "In use by a test", className: "text-blue-600 dark:text-blue-400" };
  return n.current
    ? { text: "Next to be used", className: "text-green-700 dark:text-green-400" }
    : { text: "Ready", className: "text-muted-foreground" };
}

/** The shared test phone numbers: sends in the window, cooldown left, and editing. */
export function OtpPoolPanel({ onStatus }: { onStatus?: (status: OtpPoolStatus) => void }) {
  const [pool, setPool] = useState<OtpPoolStatus | null>(null);
  const [loadedAt, setLoadedAt] = useState(0);
  const [now, setNow] = useState(0);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const accept = (status: OtpPoolStatus) => {
    setPool(status);
    setLoadedAt(Date.now());
    setNow(Date.now());
    setError("");
    onStatus?.(status);
  };

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/funnels/otp-pool");
        const body = await res.json();
        if (cancelled) return;
        if (!res.ok) throw new Error(body.error);
        accept(body);
      } catch (err: any) {
        if (!cancelled) setError(err?.message || "Couldn't load the test numbers");
      }
    };
    load();
    const refresh = setInterval(load, REFRESH_MS);
    // Counts the cooldowns down between refreshes
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      cancelled = true;
      clearInterval(refresh);
      clearInterval(tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async (numbers: string[] | null) => {
    setSaving(true);
    try {
      const res = await fetch("/api/funnels/otp-pool", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ numbers }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      accept(body);
      setDraft(null);
    } catch (err: any) {
      setError(err?.message || "Couldn't save the test numbers");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-labelledby="otp-pool-title">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="otp-pool-title" className="text-base font-semibold text-foreground">Test phone numbers</h2>
        {pool && draft === null && (
          <button
            type="button"
            className="text-sm font-medium text-brand underline-offset-2 hover:underline"
            // Starts empty: the tester never sends the full numbers back, only labels
            onClick={() => setDraft("")}
          >
            Edit numbers
          </button>
        )}
      </div>
      {error && <p role="alert" className="mb-2 text-sm text-red-600 dark:text-red-400">{error}</p>}

      {draft !== null ? (
        <div className="space-y-2">
          <label htmlFor="otp-numbers" className="block text-sm text-muted-foreground">
            Type every test number again, one per line, in international format (the full numbers are never shown here). Each must be a number on your Twilio account, so the tester can read its codes.
          </label>
          <textarea
            id="otp-numbers"
            rows={4}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="+447700900123"
            className="w-full rounded-md border border-input bg-background p-2 font-mono text-sm"
          />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={saving} onClick={() => save(draft.split(/[\n,]/).map((n) => n.trim()).filter(Boolean))}>
              {saving ? "Saving…" : "Save numbers"}
            </Button>
            <Button size="sm" variant="outline" disabled={saving} onClick={() => setDraft(null)}>Cancel</Button>
            {pool?.source === "dashboard" && (
              <Button size="sm" variant="ghost" disabled={saving} onClick={() => save(null)}>Use the numbers from .env.local</Button>
            )}
          </div>
        </div>
      ) : pool && pool.numbers.length === 0 ? (
        <p className="text-sm text-muted-foreground">No test numbers yet. Add some here, or set WBT_OTP_NUMBERS in tester/.env.local.</p>
      ) : pool ? (
        <>
          <ul className="divide-y rounded-lg border">
            {pool.numbers.map((n) => {
              const left = Math.max(0, n.cooldownMs - (now - loadedAt));
              const state = describe(n, left);
              return (
                <li key={n.number} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2 text-sm">
                  {/* A label such as "Number 1 (…9700)": the number itself is never shown */}
                  <span className="font-mono text-foreground">{n.number}</span>
                  <span className="tabular-nums text-muted-foreground">
                    {n.used} of {n.limit} sends in {pool.windowMinutes} min
                    {pool.dailyCap ? ` · ${n.usedToday} of ${pool.dailyCap} today` : ""}
                  </span>
                  <span className={`font-medium tabular-nums ${state.className}`}>{state.text}</span>
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">
            One number is used for every website until it reaches its limit, then the next one takes over.
          </p>
        </>
      ) : (
        !error && <p className="text-sm text-muted-foreground">Loading…</p>
      )}
    </section>
  );
}
