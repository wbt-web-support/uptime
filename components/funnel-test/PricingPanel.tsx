"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createClient } from "@/utils/supabase/client";
import { apiErrorMessage } from "@/utils/api-error";

// "Pricing & conditions" on the website page.
//   - Rule check: each path of the funnel's pricing rules file (tester/pricing-rules) is
//     walked on desktop, and the price shown is compared with the expected one by code.
//     A wrong price is a FAIL. One row per path: expected vs actual.
//   - From the latest test: the prices the walk saw, with plain sanity notes (a £0 price,
//     a total that isn't the sum of its items...). These are "Suspicious", never a fail.
//   - Mobile vs desktop: the same answers should give the same price.
// The AI never decides whether a price is right.

type Device = "mobile" | "desktop";
type Verdict = "pass" | "fail" | "suspicious" | "not tested";

interface DevicePricing {
  status: string;
  rulesFile: string | null;
  path: string | null;
  notes: string[];
  finalPriceText: string | null;
  answers?: string[];
}
export interface PricingFunnel {
  id: string;
  label: string;
  url: string;
  running: boolean;
  test_results: Partial<Record<Device, { pricing?: DevicePricing | null } | null>> | null;
}
interface Row {
  name: string;
  answers: string[];
  kind: "path" | "disqualify";
  verdict: Verdict;
  expected: string;
  actual: string;
  notes: string[];
}
interface Report {
  rulesFile: string;
  finishedAt: string;
  stopped: boolean;
  rows: Row[];
  status: "pass" | "fail" | "not tested";
}
interface Job {
  status: "running" | "done" | "failed";
  messages: string[];
  error?: string;
}
interface Rules {
  file: string;
  funnel: string;
  paths: string[];
  disqualify: string[];
}

const VERDICT: Record<Verdict, { word: string; cls: string }> = {
  pass: { word: "Pass", cls: "bg-emerald-100 text-emerald-800" },
  fail: { word: "Fail", cls: "bg-red-100 text-red-800" },
  suspicious: { word: "Suspicious", cls: "bg-amber-100 text-amber-800" },
  "not tested": { word: "Not tested", cls: "bg-zinc-100 text-zinc-700" },
};

function VerdictPill({ v }: { v: string }) {
  const s = VERDICT[(v as Verdict)] ?? VERDICT["not tested"];
  return <span className={`inline-block rounded px-1.5 py-0.5 text-xs font-medium ${s.cls}`}>{s.word}</span>;
}

const sameList = (a: string[] = [], b: string[] = []) =>
  a.length === b.length && a.every((x, i) => x.trim().toLowerCase() === b[i]?.trim().toLowerCase());

function FunnelPricing({ funnel }: { funnel: PricingFunnel }) {
  const supabase = useMemo(() => createClient(), []);
  const [rules, setRules] = useState<Rules | null | undefined>(undefined);
  const [testerOffline, setTesterOffline] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState("");

  const loadReport = useCallback(async () => {
    const { data } = await supabase
      .from("funnel_reports")
      .select("report, created_at")
      .eq("funnel_id", funnel.id)
      .eq("kind", "pricing")
      .order("created_at", { ascending: false })
      .limit(1);
    setReport((data?.[0]?.report as Report) ?? null);
    setCheckedAt(data?.[0]?.created_at ?? null);
  }, [supabase, funnel.id]);

  const poll = useCallback(async () => {
    const res = await fetch(`/api/funnels/pricing-check?funnelId=${encodeURIComponent(funnel.id)}`);
    const body = await res.json();
    if (!res.ok) throw new Error(body.error);
    setTesterOffline(!!body.testerOffline);
    if (body.rules !== undefined) setRules(body.rules);
    setJob(body.job);
    return body.job as Job | null;
  }, [funnel.id]);

  useEffect(() => {
    void loadReport();
    poll().catch(err => setError(apiErrorMessage(err)));
  }, [loadReport, poll]);

  const running = job?.status === "running";
  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const latest = await poll();
        if (cancelled || latest?.status === "running") return;
        if (latest?.status === "failed") setError(`The pricing check stopped: ${latest.error ?? "unknown reason"}`);
        await loadReport();
      } catch (err) {
        if (!cancelled) setError(apiErrorMessage(err));
      }
    }, 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [running, poll, loadReport]);

  const start = async () => {
    const count = (rules?.paths.length ?? 0) + (rules?.disqualify.length ?? 0);
    if (!window.confirm(`Run the pricing check for ${funnel.label}?\n\nThe quote form is walked ${count} time(s) on desktop, once per path in the rules file. Safe mode stays on: nothing is submitted unless this site is on the allowed-sites list and QA test mode is on. You can close this page meanwhile.`)) return;
    setError("");
    try {
      const res = await fetch("/api/funnels/pricing-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ funnelId: funnel.id }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      setJob(body.job);
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  };

  // From the latest normal test of this funnel
  const devices = (["mobile", "desktop"] as Device[])
    .map(d => ({ d, p: funnel.test_results?.[d]?.pricing ?? null }))
    .filter((x): x is { d: Device; p: DevicePricing } => !!x.p);
  const m = funnel.test_results?.mobile?.pricing;
  const dk = funnel.test_results?.desktop?.pricing;
  const deviceMismatch =
    m?.finalPriceText && dk?.finalPriceText && sameList(m.answers, dk.answers) && m.finalPriceText !== dk.finalPriceText
      ? `Same answers, different price: mobile showed ${m.finalPriceText}, desktop showed ${dk.finalPriceText}.`
      : null;

  return (
    <div className="rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-medium">{funnel.label}</div>
          <div className="text-xs text-muted-foreground">
            {rules === undefined
              ? testerOffline
                ? "Funnel tester is off: can't see the rules file."
                : "Looking for pricing rules..."
              : rules
                ? `Rules: ${rules.file} (${rules.paths.length} path${rules.paths.length === 1 ? "" : "s"}, ${rules.disqualify.length} disqualify case${rules.disqualify.length === 1 ? "" : "s"})`
                : "No pricing rules yet. Only the sanity checks run. Add a rules file in tester/pricing-rules (see example.json)."}
          </div>
        </div>
        {rules && (
          <button
            onClick={start}
            disabled={running || funnel.running}
            className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50"
            title={funnel.running ? "Wait for the running test to finish" : undefined}
          >
            {running ? "Checking prices..." : "Run pricing check"}
          </button>
        )}
      </div>

      {running && job?.messages.length ? (
        <div className="mt-2 text-xs text-muted-foreground">{job.messages[job.messages.length - 1]}</div>
      ) : null}
      {error && <div className="mt-2 text-sm text-red-700">{error}</div>}

      {report && (
        <div className="mt-3 overflow-x-auto">
          <div className="mb-1 text-xs text-muted-foreground">
            Last pricing check: {new Date(checkedAt ?? report.finishedAt).toLocaleString("en-GB")}
            {report.stopped && " (stopped early)"}
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="py-1 pr-3 font-normal">Path</th>
                <th className="py-1 pr-3 font-normal">Answers</th>
                <th className="py-1 pr-3 font-normal">Expected</th>
                <th className="py-1 pr-3 font-normal">Actual</th>
                <th className="py-1 font-normal">Result</th>
              </tr>
            </thead>
            <tbody>
              {report.rows.map((r, i) => (
                <tr key={i} className="border-t border-border align-top">
                  <td className="py-1.5 pr-3">
                    {r.name}
                    {r.kind === "disqualify" && <div className="text-xs text-muted-foreground">should be disqualified</div>}
                  </td>
                  <td className="py-1.5 pr-3 text-xs">{r.answers.join(" → ")}</td>
                  <td className="py-1.5 pr-3">{r.expected}</td>
                  <td className="py-1.5 pr-3">{r.actual}</td>
                  <td className="py-1.5">
                    <VerdictPill v={r.verdict} />
                    {r.notes.map((n, j) => (
                      <div key={j} className="mt-0.5 text-xs text-muted-foreground">{n}</div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(devices.length > 0 || deviceMismatch) && (
        <div className="mt-3 space-y-1 text-sm">
          <div className="text-xs text-muted-foreground">Prices seen in the latest test</div>
          {devices.map(({ d, p }) => (
            <div key={d} className="flex flex-wrap items-start gap-2">
              <span className="w-16 text-xs capitalize text-muted-foreground">{d}</span>
              <VerdictPill v={p.status} />
              <span>{p.finalPriceText ?? "no price shown"}</span>
              {p.path && <span className="text-xs text-muted-foreground">path: {p.path}</span>}
              {p.notes.length > 0 && (
                <ul className="w-full list-disc pl-24 text-xs text-muted-foreground">
                  {p.notes.map((n, i) => <li key={i}>{n}</li>)}
                </ul>
              )}
            </div>
          ))}
          {deviceMismatch && (
            <div className="flex items-start gap-2">
              <VerdictPill v="suspicious" />
              <span className="text-xs">{deviceMismatch}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function PricingPanel({ funnels }: { funnels: PricingFunnel[] }) {
  if (funnels.length === 0) return null;
  return (
    <section className="mb-10 space-y-3">
      <div>
        <h2 className="text-lg font-semibold">Pricing &amp; conditions</h2>
        <p className="text-sm text-muted-foreground">
          Checks the prices the quote form shows. A price that doesn&apos;t match the rules fails the test. Odd prices
          without rules (such as £0, or a total that doesn&apos;t add up) are only marked Suspicious.
        </p>
      </div>
      {funnels.map(f => (
        <FunnelPricing key={f.id} funnel={f} />
      ))}
    </section>
  );
}
