"use client";

import { Monitor, Smartphone } from "lucide-react";
import { deviceOutcome, type DeviceOutcome, type RunDigest } from "@/utils/funnel-report";

type Device = "mobile" | "desktop";
const DEVICES: Device[] = ["mobile", "desktop"];

interface Result {
  status: string;
  failure: string | null;
  run?: RunDigest | null;
}
export interface ReportRow {
  id: string;
  name: string;
  site: string;
  results: Partial<Record<Device, Result>>;
}

const OUTCOME: Record<DeviceOutcome, { label: string; className: string }> = {
  yes: { label: "Yes", className: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300" },
  flaky: { label: "Flaky", className: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" },
  no: { label: "No", className: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300" },
  not_submitted: { label: "Not submitted", className: "bg-muted text-foreground" },
  stopped: { label: "Didn't finish", className: "bg-muted text-muted-foreground" },
};

// Reached the thank-you page on one device but not on the other
const differs = (row: ReportRow) => {
  const outcomes = DEVICES.map((d) => row.results[d]).filter((r): r is Result => !!r).map(deviceOutcome);
  return outcomes.includes("no") && outcomes.some((o) => o === "yes" || o === "flaky");
};

const linkClass = "font-medium text-brand underline-offset-2 hover:underline";

function DeviceCells({ result }: { result?: Result }) {
  if (!result) return <td colSpan={4} className="px-3 py-2.5 text-muted-foreground">Not tested</td>;
  const outcome = OUTCOME[deviceOutcome(result)];
  const run = result.run;
  const failed = deviceOutcome(result) === "no";
  return (
    <>
      <td className="px-3 py-2.5">
        <span className={`whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ${outcome.className}`}>{outcome.label}</span>
      </td>
      <td className="px-3 py-2.5 tabular-nums">{failed && run ? `Step ${run.last_step}` : "—"}</td>
      <td className="px-3 py-2.5">
        {failed ? <span className="font-mono text-xs" title={result.failure ?? undefined}>{run?.reason ?? "OTHER"}</span> : "—"}
        {run && run.retries > 0 && (
          <span className="block text-xs text-muted-foreground" title={run.retry_notes.join("\n")}>
            {run.retries} {run.retries === 1 ? "retry" : "retries"}
          </span>
        )}
        {run?.blocker && <span className="block max-w-56 truncate font-mono text-xs text-muted-foreground" title={run.blocker}>Covered by {run.blocker}</span>}
        {run?.twilio_error && <span className="block text-xs text-muted-foreground">Twilio error {run.twilio_error}</span>}
        {run?.otp_number && <span className="block text-xs text-muted-foreground">OTP number {/^Number/.test(run.otp_number) ? run.otp_number : `…${run.otp_number.slice(-4)}`}</span>}
        {run?.same_answers === false && <span className="block text-xs text-amber-700 dark:text-amber-400">Took a different path to mobile</span>}
      </td>
      <td className="whitespace-nowrap px-3 py-2.5">
        {run?.screenshot && (
          <a className={linkClass} href={`/api/funnels/screenshot?path=${encodeURIComponent(run.screenshot)}`} target="_blank" rel="noopener noreferrer">Screenshot</a>
        )}
        {run?.screenshot && run.trace && " · "}
        {run?.trace && <a className={linkClass} href={`/api/funnels/trace?path=${encodeURIComponent(run.trace)}`}>Trace</a>}
        {!run?.screenshot && !run?.trace && "—"}
      </td>
    </>
  );
}

/** Funnel x device: did it reach the thank-you page, and if not, where and why. */
export function DeviceReport({ rows }: { rows: ReportRow[] }) {
  if (rows.length === 0) return null;
  // Funnels that work on one device only come first
  const sorted = [...rows].sort((a, b) => Number(differs(b)) - Number(differs(a)));
  const count = rows.filter(differs).length;
  const head = "px-3 py-2 text-left text-xs font-medium text-muted-foreground";
  return (
    <details className="mb-6 rounded-lg border" open>
      <summary className="cursor-pointer px-4 py-3 text-base font-semibold text-foreground">
        Results by device
        <span className="ml-2 text-sm font-normal text-muted-foreground">
          {count > 0 ? `${count} ${count === 1 ? "funnel works" : "funnels work"} on one device but not the other` : "Latest test of each funnel"}
        </span>
      </summary>
      <div className="max-h-[28rem] overflow-auto border-t">
        <table className="w-full min-w-[44rem] text-sm">
          <thead className="sticky top-0 bg-background">
            <tr className="border-b">
              <th className={head}>Funnel</th>
              <th className={head}>Device</th>
              <th className={head}>Thank-you page</th>
              <th className={head}>Failing step</th>
              <th className={head}>Reason</th>
              <th className={head}>Evidence</th>
            </tr>
          </thead>
          {sorted.map((row) => {
            const highlight = differs(row);
            return (
              <tbody key={row.id} className={`border-b last:border-b-0 ${highlight ? "bg-amber-50 dark:bg-amber-950/30" : ""}`}>
                {DEVICES.map((d, i) => {
                  const Icon = d === "mobile" ? Smartphone : Monitor;
                  return (
                    <tr key={d} className="align-top">
                      {i === 0 && (
                        <th scope="rowgroup" rowSpan={2} className="max-w-64 px-3 py-2.5 text-left font-medium text-foreground">
                          {row.name}
                          <span className="block text-xs font-normal text-muted-foreground">{row.site}</span>
                          {highlight && <span className="mt-1 block text-xs font-semibold text-amber-800 dark:text-amber-300">Works on one device only</span>}
                        </th>
                      )}
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <Icon className="mr-1.5 inline h-4 w-4 text-muted-foreground" />
                        {d === "mobile" ? "Mobile" : "Desktop"}
                      </td>
                      <DeviceCells result={row.results[d]} />
                    </tr>
                  );
                })}
              </tbody>
            );
          })}
        </table>
      </div>
    </details>
  );
}
