"use client";

import { useEffect, useRef } from "react";
import { Clock, Monitor, RefreshCw, Smartphone } from "lucide-react";
import { classifyMessage, deriveProgress, isWaitingForOtp, LOG_STYLE } from "@/utils/funnel-report";

// Live view of a running funnel test, per device: what it is doing (phase and progress
// bar), what the browser is looking at right now (latest screenshot), and the walker's
// step log. Fed by /api/funnels/test/status (its "live" field) every few seconds.
// The messages are the tester's own progress lines: phone numbers are already shown as
// "Number N (…1234)" and OTP codes are never in them.

type Device = "mobile" | "desktop";

// Mirrors LiveRun in utils/funnel-tester.ts
export interface LiveRun {
  status: "queued" | "running" | "completed" | "failed";
  messages: string[];
  latestScreenshot?: string;
  waitingForOtpCapacity?: boolean;
}
export type LiveRuns = Partial<Record<Device, LiveRun>>;

const screenshotUrl = (path: string) => `/api/funnels/screenshot?path=${encodeURIComponent(path)}`;

function StatusBadge({ run }: { run: LiveRun }) {
  const base = "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold";
  if (run.status === "queued") return <span className={`${base} bg-muted text-muted-foreground`}>Waiting for the other device</span>;
  if (run.status === "running" && run.waitingForOtpCapacity) {
    return (
      <span className={`${base} bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300`}>
        <Clock className="h-3 w-3" /> Waiting for a free test number
      </span>
    );
  }
  if (run.status === "running") {
    return isWaitingForOtp(run.messages) ? (
      <span className={`${base} bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-400`}>
        <RefreshCw className="h-3 w-3 animate-spin" /> Waiting for SMS code…
      </span>
    ) : (
      <span className={`${base} bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-400`}>
        <RefreshCw className="h-3 w-3 animate-spin" /> Running
      </span>
    );
  }
  if (run.status === "completed") return <span className={`${base} bg-muted text-muted-foreground`}>Done, saving…</span>;
  return <span className={`${base} bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-400`}>Stopped with an error</span>;
}

function DeviceLive({ device, run }: { device: Device; run: LiveRun }) {
  const logRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [run.messages.length]);
  const { phase, detail, percent } = deriveProgress(run.messages);
  const Icon = device === "mobile" ? Smartphone : Monitor;

  return (
    <div className="min-w-0 rounded-lg border bg-background p-3">
      <div className="mb-2 flex items-center gap-2 text-sm font-medium">
        <Icon className="h-4 w-4 text-muted-foreground" />
        {device === "mobile" ? "Mobile" : "Desktop"}
        <span className="ml-auto">
          <StatusBadge run={run} />
        </span>
      </div>
      {run.status !== "queued" && (
        <div className="space-y-3">
          <div>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-sm font-semibold">{phase}</span>
              <span className="truncate text-xs text-muted-foreground">{detail}</span>
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-brand transition-all duration-700" style={{ width: `${percent}%` }} />
            </div>
          </div>
          {run.latestScreenshot && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={run.latestScreenshot}
              src={screenshotUrl(run.latestScreenshot)}
              alt="What the browser is looking at right now"
              className="max-h-72 w-full rounded-md border object-contain object-top"
            />
          )}
          <div ref={logRef} className="max-h-56 overflow-y-auto rounded-md bg-[#0b0f19] p-3 font-mono text-[11.5px] leading-relaxed">
            {run.messages.length === 0 && <div className="italic text-gray-500">starting…</div>}
            {run.messages.map((m, i) => {
              const { icon, className } = LOG_STYLE[classifyMessage(m)];
              return (
                <div key={i} className="flex gap-2">
                  <span className={`shrink-0 ${className}`}>{icon}</span>
                  <span className="break-all text-gray-300">{m}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** The live view for one running test: one box per device taking part. */
export function LiveRunPanel({ live, message }: { live?: LiveRuns; message?: string }) {
  const devices = (["mobile", "desktop"] as Device[]).filter(d => live?.[d]);
  if (devices.length === 0) {
    // The landing page check runs before the form test: no device runs yet
    return <p className="text-sm text-blue-700 dark:text-blue-300">{message || "Starting…"}</p>;
  }
  return (
    <div className="space-y-2">
      {message && <p className="truncate text-xs text-blue-700 dark:text-blue-300" title={message}>{message}</p>}
      <div className="grid gap-3 lg:grid-cols-2">
        {devices.map(d => (
          <DeviceLive key={d} device={d} run={live![d]!} />
        ))}
      </div>
    </div>
  );
}
