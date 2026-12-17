"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, Info, Play, RefreshCw, Send, ShieldCheck, Trash2, XCircle } from "lucide-react";
import { createClient } from "@/utils/supabase/client";
import { apiErrorMessage } from "@/utils/api-error";
import { explainIssue, SAFE_STOP_WORDS } from "@/utils/funnel-report";
import { notReadyReason, readinessItems, type QaStatus } from "@/utils/readiness";
import type { KnownIssuesApi } from "@/utils/known-issues";
import type { SiteIssue } from "@/utils/site-issues";
import { ReadinessChecklist } from "@/components/funnel-test/ReadinessChecklist";
import { IssueFilterTabs, IssueList, issueCounts, type IssueFilter } from "@/components/funnel-test/IssueList";

// QA test mode for one website (see README-QA-TEST-MODE.md):
//   - "Ready for real test?": a checklist with a green or red tick per requirement. A red
//     item says what to do and who does it (issue catalog). "Run test submission" stays
//     off, with the reason shown, until every item is green.
//   - the QA Test Report of each funnel's last test: its issues first (each explained,
//     with Mark as known), PASS/FAIL per step, the emails Laravel captured (none of them
//     reached the client), and the "tracking seen, not sent" table
//   - Clear test data: preview what would be deleted, confirm, delete
//   - Approve: allow watched live test submits on this site (live only, after the blockers)
// Real customers are never affected: only a submit with the secret test email AND a
// test phone number is a test. Nothing here shows the secret, codes or phone numbers.

type Device = "mobile" | "desktop";
const DEVICES: Device[] = ["mobile", "desktop"];

export interface QaFunnel {
  id: string;
  label: string;
  url: string;
  running: boolean;
  test_results: Partial<Record<Device, { report_id?: string | null } | undefined>> | null;
}

// The parts of the tester's QaReport shown here (tester/src/qa/report.ts)
interface QaIssue {
  code?: string;
  subject?: string;
  fromRunFailure?: boolean;
  step: number | null;
  name: string;
  what: string;
  severity: string;
  cause: string | null;
  fix: string | null;
}
interface QaReport {
  mode: "qa-submit" | "safe";
  environment: "staging" | "live" | null;
  runId: string | null;
  guard: { asked: boolean; ok: boolean; reasons: string[] } | null;
  steps: { step: number; url: string; result: "PASS" | "FAIL"; note: string }[];
  submit: { status: "TESTED" | "NOT TESTED"; reason: string | null };
  payment: { status: "NOT TESTED"; reason: string };
  messages: {
    checked: boolean;
    reason: string | null;
    messages: { role: string; subject: string; status: string; wouldHaveGoneTo: string[]; cc: string[] }[];
    lines: { check: string; result: "PASS" | "FAIL"; severity: string; detail: string }[];
  } | null;
  tracking: {
    funnelType: string;
    rows: { event: string; source: string; steps: number[]; count: number; fired: string }[];
    notVerified: string[];
    tagManagersBlocked: boolean;
  };
  blocked: { crm: number; finance: number; tracking: number; postcodeAnswers: number; leaksPrevented: number };
  issues: QaIssue[];
  verdict: string;
  verdictOk: boolean;
}

interface Preview {
  tables: Record<string, number>;
  kept: Record<string, string>;
  total: number;
  token: string;
}

const Pass = ({ ok }: { ok: boolean }) =>
  ok ? (
    <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
      <CheckCircle2 className="h-4 w-4" /> PASS
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 font-medium text-rose-700 dark:text-rose-400">
      <XCircle className="h-4 w-4" /> FAIL
    </span>
  );

async function qaFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/funnels/qa/${path}`, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`);
  return body as T;
}

const asSeverity = (s: string): SiteIssue["severity"] => (s === "Critical" || s === "Warning" || s === "Info" ? s : "Warning");

/** A QA report's issues, explained from the issue catalog (older reports have no codes) */
export function qaIssuesOf(qa: QaReport, device: Device, funnel?: { id: string; label: string }): SiteIssue[] {
  return qa.issues.map((i, n) => {
    const e = i.code
      ? explainIssue(i.code, `${i.step !== null ? `Step ${i.step}: ` : ""}${i.what}`, i.subject ?? "")
      : explainIssue("UNKNOWN_FAILURE", `${i.name}: ${i.what}`, i.name);
    return {
      ...e,
      severity: asSeverity(i.severity),
      key: `${funnel?.id ?? ""}|${device}|${e.code}|${e.fingerprint}|${n}`,
      device,
      funnelId: funnel?.id,
      funnelLabel: funnel?.label,
      affectsStatus: !!i.fromRunFailure,
      source: "qa" as const,
    };
  });
}

/** The verdict as shown: safe-mode stops say so, and known issues aren't counted. */
function shownVerdict(qa: QaReport, issues: SiteIssue[], site: string, known: KnownIssuesApi | null) {
  const counted = issues.filter(i => i.severity !== "Info");
  const { active, known: quiet } = issueCounts(counted, site, known);
  // ❌ only for a critical issue; warnings only (e.g. a script error on the page) get ⚠️
  const critical = counted.filter(i => i.severity === "Critical" && !known?.find(site, i)).length;
  if (active > 0)
    return { text: `${active} issue${active === 1 ? "" : "s"} found ${critical ? `❌ (${critical} critical)` : "⚠️"}${quiet ? ` · ${quiet} known` : ""}`, hasIssues: true };
  if (qa.mode === "safe" && qa.submit.status === "NOT TESTED") return { text: `${SAFE_STOP_WORDS}${quiet ? ` · ${quiet} known` : ""}`, hasIssues: false };
  if (quiet > 0) return { text: `No active issues · ${quiet} known`, hasIssues: false };
  return { text: qa.verdict, hasIssues: false };
}

export function QaPanel({ host, funnels, onRun, known }: { host: string; funnels: QaFunnel[]; onRun: (funnelId: string) => void; known: KnownIssuesApi | null }) {
  const supabase = useMemo(() => createClient(), []);
  const [status, setStatus] = useState<QaStatus | null>(null);
  const [statusError, setStatusError] = useState("");
  const [checking, setChecking] = useState(true);
  const [reports, setReports] = useState<Record<string, QaReport | null>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");

  const loadStatus = useCallback(async () => {
    setStatusError("");
    setChecking(true);
    try {
      setStatus(await qaFetch<QaStatus>("status"));
    } catch (err) {
      setStatusError(apiErrorMessage(err));
    }
    setChecking(false);
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // The QA part of each funnel's last report per device (only that part, not the whole report)
  const ids = useMemo(() => {
    const out = new Set<string>();
    for (const f of funnels) for (const d of DEVICES) if (f.test_results?.[d]?.report_id) out.add(f.test_results[d]!.report_id!);
    return Array.from(out).sort();
  }, [funnels]);
  const idKey = ids.join(",");

  useEffect(() => {
    if (!idKey) return;
    let cancelled = false;
    supabase
      .from("funnel_reports")
      .select("id, qa:report->qa")
      .in("id", idKey.split(","))
      .then(({ data }) => {
        if (!cancelled) setReports(Object.fromEntries((data ?? []).map(r => [r.id as string, (r.qa as QaReport | null) ?? null])));
      });
    return () => {
      cancelled = true;
    };
  }, [supabase, idKey]);

  const l = status?.laravel;
  const approved = !!status?.tester?.approvedHosts?.[host.replace(/^www\./, "")];
  // "Ready for real test?": every item must be green before a test submission
  const items = readinessItems(status, host, funnels.map(f => f.url));
  const ready = items.length > 0 && items.every(i => i.ok);
  const blockedReason = status ? notReadyReason(items) : statusError ? `Couldn't check the set-up: ${statusError}` : "Checking the set-up...";
  const redCount = items.filter(i => !i.ok).length;

  // Opens a report and jumps to its issue list
  const openIssues = (key: string) => {
    setOpen(key);
    setTimeout(() => document.getElementById(`qa-issues-${key}`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };

  const startClear = async () => {
    setBusy("preview");
    setNote("");
    try {
      setPreview(await qaFetch<Preview>("test-data/preview", { method: "POST", body: "{}" }));
    } catch (err) {
      setNote(apiErrorMessage(err));
    }
    setBusy("");
  };

  const confirmClear = async () => {
    if (!preview) return;
    if (!window.confirm(`Delete ${preview.total} test row${preview.total === 1 ? "" : "s"}? Only rows marked as test AND carrying the secret test email are deleted. This can't be undone.`)) return;
    setBusy("delete");
    try {
      const done = await qaFetch<{ total: number }>("test-data/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: preview.token }),
      });
      setNote(`Deleted ${done.total} test row${done.total === 1 ? "" : "s"}.`);
      setPreview(null);
    } catch (err) {
      // Laravel refuses when the data changed since the preview: preview again
      setNote(`${apiErrorMessage(err)} Press "Clear test data" again for a fresh preview.`);
      setPreview(null);
    }
    setBusy("");
  };

  // "Allow test submits" for this website. Off by default. On only puts the website on the
  // allowed-sites list: every other checklist item must still be green before a submit.
  const siteKey = host.replace(/^www\./, "").toLowerCase();
  const inEnvList = (status?.tester.envAllowedSubmitHosts ?? []).some(h => siteKey === h || siteKey.endsWith(`.${h}`));
  const switchedOn = status?.tester.submitSites?.[siteKey] ?? null;
  const toggleSubmitSite = async () => {
    const next = !switchedOn;
    if (
      next &&
      !window.confirm(
        `Allow test submits on ${siteKey}?\n\nOnly do this when Poornima has confirmed this website's form goes to the Laravel quote builder with QA test mode installed. Otherwise a test could create a real lead for the client.\n\nThe tester still checks everything in "Ready for real test?" before each submit.`
      )
    )
      return;
    setBusy("submit-site");
    try {
      await qaFetch("submit-site", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ host: siteKey, allowed: next }) });
      await loadStatus();
    } catch (err) {
      setNote(apiErrorMessage(err));
    }
    setBusy("");
  };

  const toggleApprove = async () => {
    const next = !approved;
    if (next && !window.confirm(`Approve ${host} for watched live test submits?\n\nOnly do this when the go-live blockers are done and someone is watching the run. Test emails still go to the QA inbox only.`)) return;
    setBusy("approve");
    try {
      await qaFetch("approve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ host: host.replace(/^www\./, ""), approved: next }) });
      await loadStatus();
    } catch (err) {
      setNote(apiErrorMessage(err));
    }
    setBusy("");
  };

  return (
    <section className="mb-10">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            QA test mode
            {status && (
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                  ready ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "bg-muted text-muted-foreground"
                }`}
              >
                {ready ? `TEST submits on (${l?.environment ?? "?"})` : "SAFE: no real submits"}
              </span>
            )}
          </h2>
          <p className="text-sm text-muted-foreground">
            Test submits use a secret test email and a test phone: their emails go only to the QA inbox, never to the client. Real customers are never affected.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void loadStatus()} className="inline-flex items-center gap-1 rounded-md border px-3 py-1.5 text-sm hover:bg-muted">
            <RefreshCw className="h-4 w-4" /> Check set-up
          </button>
          <button
            type="button"
            onClick={() => void startClear()}
            disabled={!!busy || !l?.enabled}
            title={l?.enabled ? undefined : "Needs Laravel's QA test mode (see the checklist)"}
            className="inline-flex items-center gap-1 rounded-md border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50"
          >
            <Trash2 className="h-4 w-4" /> Clear test data
          </button>
          {l?.environment === "live" && (
            <button
              type="button"
              onClick={() => void toggleApprove()}
              disabled={!!busy}
              className="inline-flex items-center gap-1 rounded-md border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50"
            >
              <ShieldCheck className="h-4 w-4" /> {approved ? "Remove approval" : "Approve for live test"}
            </button>
          )}
        </div>
      </div>

      {status && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border bg-card px-4 py-3 text-sm">
          <Send className="h-4 w-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <span className="font-medium">Allow test submits on this website</span>
            <span className="ml-2 text-muted-foreground">
              {inEnvList
                ? "On: listed in tester/.env.local (WBT_ALLOWED_SUBMIT_HOSTS)"
                : switchedOn
                  ? `On since ${new Date(switchedOn.allowedAt).toLocaleString()}`
                  : "Off: tests stop before the form is sent (safe mode)"}
            </span>
          </div>
          {!inEnvList && (
            <button
              type="button"
              role="switch"
              aria-checked={!!switchedOn}
              onClick={() => void toggleSubmitSite()}
              disabled={!!busy}
              title={switchedOn ? "Switch off: this website goes back to safe mode" : "Switch on: allow test submits here"}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${switchedOn ? "bg-emerald-600" : "bg-muted-foreground/30"}`}
            >
              <span className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${switchedOn ? "translate-x-5" : "translate-x-0.5"}`} />
            </button>
          )}
        </div>
      )}

      <ReadinessChecklist items={items} loading={checking && !status} error={statusError} />
      {note && <p className="mb-3 text-sm">{note}</p>}

      {preview && (
        <div className="mb-4 rounded-xl border bg-card p-4 text-sm">
          <p className="mb-2 font-medium">
            {preview.total === 0 ? "No test data to delete." : `${preview.total} test row${preview.total === 1 ? "" : "s"} would be deleted:`}
          </p>
          <ul className="mb-2 list-disc pl-5">
            {Object.entries(preview.tables)
              .filter(([, n]) => n > 0)
              .map(([table, n]) => (
                <li key={table}>
                  {table}: {n}
                </li>
              ))}
          </ul>
          {Object.keys(preview.kept).length > 0 && (
            <p className="mb-2 text-muted-foreground">
              Kept (can&apos;t be matched to the test email safely): {Object.entries(preview.kept).map(([t2, why2]) => `${t2} (${why2})`).join(", ")}
            </p>
          )}
          <div className="flex gap-2">
            {preview.total > 0 && (
              <button type="button" onClick={() => void confirmClear()} disabled={!!busy} className="rounded-md bg-rose-600 px-3 py-1.5 text-white disabled:opacity-50">
                Delete these
              </button>
            )}
            <button type="button" onClick={() => setPreview(null)} className="rounded-md border px-3 py-1.5">
              Cancel
            </button>
          </div>
        </div>
      )}

      {!ready && (
        <p className="mb-2 flex items-start gap-1.5 text-sm text-muted-foreground">
          <Info className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Run test submission is off until every item in &quot;Ready for real test?&quot; is green
            {status ? ` (${redCount} red now)` : ""}. Normal tests (safe mode) still run with Run test above.
          </span>
        </p>
      )}

      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-sm">
          <thead className="border-b bg-muted/40 text-left">
            <tr>
              <th className="px-3 py-2 font-medium">Funnel</th>
              <th className="px-3 py-2 font-medium">Device</th>
              <th className="px-3 py-2 font-medium">Last QA verdict</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {funnels.map(f =>
              DEVICES.map((d, i) => {
                const id = f.test_results?.[d]?.report_id ?? null;
                const qa = id ? reports[id] : null;
                const key = `${f.id}:${d}`;
                const issues = qa ? qaIssuesOf(qa, d, { id: f.id, label: f.label }) : [];
                const verdict = qa ? shownVerdict(qa, issues, host, known) : null;
                const runTitle = f.running ? "A test is running for this funnel" : ready ? "Runs the test with the secret test identity" : blockedReason;
                return (
                  <Fragment key={key}>
                    <tr className="border-b last:border-0">
                      <td className="px-3 py-2">{i === 0 ? f.label : ""}</td>
                      <td className="px-3 py-2 capitalize">{d}</td>
                      <td className="px-3 py-2">
                        {qa && verdict ? (
                          <button
                            type="button"
                            onClick={() => (open === key ? setOpen(null) : verdict.hasIssues ? openIssues(key) : setOpen(key))}
                            className={`text-left underline underline-offset-2 hover:no-underline ${verdict.hasIssues ? "font-medium text-rose-700 dark:text-rose-400" : ""}`}
                            title={verdict.hasIssues ? "Show the issues" : "Show the QA report"}
                          >
                            {verdict.text}
                          </button>
                        ) : (
                          <span className="text-muted-foreground">{id ? "tested before QA test mode" : "not tested yet"}</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {i === 0 && (
                          <div className="flex flex-col items-end gap-0.5">
                            {/* The title sits on a wrapper: a disabled button shows no tooltip in every browser */}
                            <span title={runTitle} className={ready && !f.running ? "" : "cursor-not-allowed"}>
                              <button
                                type="button"
                                onClick={() => onRun(f.id)}
                                disabled={f.running || !ready}
                                aria-describedby={ready ? undefined : `qa-not-ready-${f.id}`}
                                className="inline-flex items-center gap-1 rounded-md border px-2 py-1 hover:bg-muted disabled:pointer-events-none disabled:opacity-50"
                              >
                                <Play className="h-3.5 w-3.5" /> Run test submission
                              </button>
                            </span>
                            {!ready && (
                              <span id={`qa-not-ready-${f.id}`} className="text-[11px] text-muted-foreground">
                                {status ? `Not ready: ${redCount} red item${redCount === 1 ? "" : "s"} above` : "Checking set-up..."}
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                    {open === key && qa && (
                      <tr className="border-b">
                        <td colSpan={4} className="px-3 py-3">
                          <QaReportView qa={qa} issues={issues} site={host} known={known} anchorId={`qa-issues-${key}`} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// One QA Test Report, as the tester built it. Its issues come first, each explained from
// the issue catalog, with Mark as known.
export function QaReportView({
  qa,
  issues,
  site,
  known,
  anchorId,
}: {
  qa: QaReport;
  issues: SiteIssue[];
  site: string;
  known: KnownIssuesApi | null;
  anchorId: string;
}) {
  const [filter, setFilter] = useState<IssueFilter>("active");
  const counts = issueCounts(issues, site, known);
  const verdict = shownVerdict(qa, issues, site, known);
  return (
    <div className="space-y-4">
      <div className={`rounded-lg p-3 font-medium ${qa.verdictOk ? "bg-emerald-50 dark:bg-emerald-950/40" : "bg-amber-50 dark:bg-amber-950/40"}`}>
        {verdict.hasIssues ? (
          <button
            type="button"
            className="underline underline-offset-2 hover:no-underline"
            onClick={() => document.getElementById(anchorId)?.scrollIntoView({ behavior: "smooth", block: "start" })}
          >
            {verdict.text}
          </button>
        ) : (
          verdict.text
        )}
        <div className="mt-1 text-xs font-normal text-muted-foreground">
          Mode: {qa.mode === "qa-submit" ? `test submit (${qa.environment ?? "?"} server)` : SAFE_STOP_WORDS} · Submit: {qa.submit.status}
          {qa.submit.reason ? ` (${qa.submit.reason})` : ""} · Payment: {qa.payment.status} ({qa.payment.reason})
        </div>
        {qa.guard && !qa.guard.ok && <div className="mt-1 text-xs font-normal">Safety guard said no: {qa.guard.reasons.join("; ")}</div>}
      </div>

      <div id={anchorId} className="scroll-mt-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium">Issues</h3>
          {issues.length > 0 && <IssueFilterTabs value={filter} onChange={setFilter} counts={counts} />}
        </div>
        <IssueList issues={issues} site={site} api={known} filter={filter} emptyText="No issues in this run." />
      </div>

      <div>
        <h3 className="mb-1 font-medium">Steps</h3>
        <ul className="space-y-0.5">
          {qa.steps.map(s => (
            <li key={s.step} className="flex gap-3">
              <Pass ok={s.result === "PASS"} />
              <span>
                Step {s.step}: {s.note}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <div>
        <h3 className="mb-1 font-medium">Emails (captured, never sent to the client)</h3>
        {!qa.messages ? (
          <p className="text-muted-foreground">Not checked: no test submit in this run.</p>
        ) : !qa.messages.checked ? (
          <p className="text-muted-foreground">Not checked: {qa.messages.reason}</p>
        ) : (
          <>
            <ul className="mb-2 space-y-0.5">
              {qa.messages.messages.map((m, n) => (
                <li key={n}>
                  <span className="font-medium capitalize">{m.role}</span>: &quot;{m.subject}&quot; · {m.status.replace(/_/g, " ")} · would have gone to{" "}
                  {m.wouldHaveGoneTo.join(", ") || "nobody"}
                  {m.cc.length > 0 && <> (cc {m.cc.join(", ")})</>}
                </li>
              ))}
            </ul>
            <ul className="space-y-0.5">
              {qa.messages.lines.map((c, n) => (
                <li key={n} className="flex gap-3">
                  <Pass ok={c.result === "PASS"} />
                  <span>
                    {c.check}
                    {c.detail && <span className="text-muted-foreground"> · {c.detail}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <div>
        <h3 className="mb-1 font-medium">Tracking seen, not sent ({qa.tracking.funnelType})</h3>
        {qa.tracking.rows.length === 0 ? (
          <p className="text-muted-foreground">No tracking events seen.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="py-1 pr-3 font-normal">Event</th>
                <th className="py-1 pr-3 font-normal">Where</th>
                <th className="py-1 pr-3 font-normal">Step</th>
                <th className="py-1 font-normal">Fired</th>
              </tr>
            </thead>
            <tbody>
              {qa.tracking.rows.map(r => (
                <tr key={`${r.source}|${r.event}`}>
                  <td className="py-0.5 pr-3 font-mono text-xs">{r.event}</td>
                  <td className="py-0.5 pr-3">{r.source}</td>
                  <td className="py-0.5 pr-3">{r.steps.join(", ") || "-"}</td>
                  <td className={`py-0.5 ${r.fired === "once" ? "" : "text-amber-700 dark:text-amber-400"}`}>{r.fired}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {qa.tracking.notVerified.length > 0 && (
          <p className="mt-1 text-xs text-muted-foreground">
            Couldn&apos;t be checked (tag manager blocked on the live site): {qa.tracking.notVerified.join(", ")}
          </p>
        )}
        <p className="mt-1 text-xs text-muted-foreground">
          Stopped in this run: {qa.blocked.tracking} tracking hits, {qa.blocked.crm} CRM calls, {qa.blocked.finance} finance calls; {qa.blocked.postcodeAnswers} postcode lookups answered from the saved test address
          {qa.blocked.leaksPrevented > 0 && <>; {qa.blocked.leaksPrevented} attempts to send the test contact details elsewhere stopped</>}.
        </p>
      </div>
    </div>
  );
}
