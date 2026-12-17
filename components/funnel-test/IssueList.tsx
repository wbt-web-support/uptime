"use client";

import { useState } from "react";
import { BellOff, Bell } from "lucide-react";
import { WHO_LABEL } from "@/tester/src/issueCatalog";
import type { KnownIssue, KnownIssuesApi } from "@/utils/known-issues";
import type { SiteIssue } from "@/utils/site-issues";

// Issues explained from the issue catalog (tester/src/issueCatalog.ts), each with:
//   a plain title, "Why this happened", "What to do" (numbered), "Who does it", a severity
// and a "Mark as known" button. A known issue stays visible but grey, and becomes active
// again when its details change or its expiry date passes (utils/known-issues.ts).

export type IssueFilter = "active" | "known" | "all";

const SEVERITY_STYLE: Record<string, { pill: string; border: string }> = {
  Critical: { pill: "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300", border: "border-l-rose-500" },
  Warning: { pill: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300", border: "border-l-amber-500" },
  Info: { pill: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300", border: "border-l-sky-400" },
};

const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** Active / Known / All, with counts */
export function IssueFilterTabs({ value, onChange, counts }: { value: IssueFilter; onChange: (f: IssueFilter) => void; counts: { active: number; known: number } }) {
  const tabs: { key: IssueFilter; label: string }[] = [
    { key: "active", label: `Active (${counts.active})` },
    { key: "known", label: `Known (${counts.known})` },
    { key: "all", label: `All (${counts.active + counts.known})` },
  ];
  return (
    <div className="inline-flex rounded-md border p-0.5 text-xs" role="tablist" aria-label="Which issues to show">
      {tabs.map(t => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={value === t.key}
          onClick={() => onChange(t.key)}
          className={`rounded px-2.5 py-1 font-medium ${value === t.key ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground"}`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function IssueCard({ issue, site, known, api }: { issue: SiteIssue; site: string; known: KnownIssue | null; api: KnownIssuesApi | null }) {
  const [form, setForm] = useState(false);
  const [note, setNote] = useState("");
  const [until, setUntil] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(!known);
  const sev = SEVERITY_STYLE[issue.severity] ?? SEVERITY_STYLE.Info;
  const quiet = !!known;

  const save = async () => {
    if (!api) return;
    setBusy(true);
    setError("");
    try {
      // The expiry date is the end of that day
      const expiresAt = until ? new Date(`${until}T23:59:59`).toISOString() : null;
      await api.mark(site, { device: issue.device, code: issue.code, fingerprint: issue.fingerprint, title: issue.title, detail: issue.detail || issue.what }, note, expiresAt);
      setForm(false);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusy(false);
  };

  const reactivate = async () => {
    if (!api || !known) return;
    setBusy(true);
    setError("");
    try {
      await api.unmark(known.id);
      setOpen(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusy(false);
  };

  const markDisabled = !api || api.missingTable;
  return (
    <li
      className={`rounded-lg border border-l-4 p-3 text-sm ${
        quiet ? "border-l-zinc-300 border-dashed bg-muted/40 text-muted-foreground dark:border-l-zinc-600" : `${sev.border} bg-card`
      }`}
    >
      <div className="flex flex-wrap items-center gap-2">
        {quiet ? (
          <span className="rounded bg-zinc-200 px-1.5 py-0.5 text-xs font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">Known</span>
        ) : (
          <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${sev.pill}`}>{issue.severity}</span>
        )}
        <button type="button" onClick={() => setOpen(!open)} className={`text-left font-semibold ${quiet ? "" : "text-foreground"} hover:underline`}>
          {issue.title}
        </button>
        <span className="text-xs text-muted-foreground">
          {issue.funnelLabel ? `${issue.funnelLabel} · ` : ""}
          {issue.device === "both" ? "both devices" : issue.device}
        </span>
        <span className="ml-auto rounded-full border px-2 py-0.5 text-[11px]">Who: {WHO_LABEL[issue.who]}</span>
      </div>

      {quiet && known && (
        <p className="mt-1 text-xs">
          Marked as known on {shortDate(known.created_at)}
          {known.expires_at ? `, until ${shortDate(known.expires_at)}` : ""}
          {known.note ? ` · "${known.note}"` : ""}
        </p>
      )}

      {open && (
        <div className="mt-2 space-y-2">
          {issue.detail && issue.detail !== issue.why && (
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide opacity-70">What the tester saw</div>
              <p className="break-words">{issue.detail}</p>
            </div>
          )}
          {issue.chips && (
            <div className="flex flex-wrap gap-1.5">
              {issue.chips.map((c, j) => (
                <span key={j} className="rounded bg-muted px-2 py-0.5 text-xs font-medium">
                  {c}
                </span>
              ))}
            </div>
          )}
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide opacity-70">Why this happened</div>
            <p>{issue.why}</p>
          </div>
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide opacity-70">What to do</div>
            <ol className="list-decimal space-y-0.5 pl-5">
              {issue.steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          </div>
          <div className="text-xs">
            <span className="font-semibold">Who does it:</span> {WHO_LABEL[issue.who]}
          </div>
        </div>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {quiet ? (
          <button type="button" disabled={busy || !api} onClick={() => void reactivate()} className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50">
            <Bell className="h-3.5 w-3.5" /> Make active again
          </button>
        ) : (
          !form && (
            <button
              type="button"
              disabled={markDisabled}
              onClick={() => setForm(true)}
              title={api?.missingTable ? "The known-issue table isn't set up yet: run migrations/add_funnel_known_issues.sql in Supabase." : "Keep it visible but quiet: it won't change the funnel's status"}
              className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50"
            >
              <BellOff className="h-3.5 w-3.5" /> Mark as known
            </button>
          )
        )}
        {api?.missingTable && !quiet && <span className="text-xs text-muted-foreground">Mark as known needs the new table (migrations/add_funnel_known_issues.sql).</span>}
      </div>

      {form && (
        <div className="mt-2 flex flex-wrap items-end gap-2 rounded-md border bg-muted/30 p-2">
          <label className="flex min-w-[220px] flex-1 flex-col text-xs">
            Note (optional)
            <input value={note} onChange={e => setNote(e.target.value)} maxLength={500} placeholder="e.g. client knows, fix booked for March" className="mt-0.5 rounded border bg-background px-2 py-1 text-sm" />
          </label>
          <label className="flex flex-col text-xs">
            Quiet until (optional)
            <input type="date" value={until} min={new Date().toISOString().slice(0, 10)} onChange={e => setUntil(e.target.value)} className="mt-0.5 rounded border bg-background px-2 py-1 text-sm" />
          </label>
          <button type="button" disabled={busy} onClick={() => void save()} className="rounded-md bg-foreground px-3 py-1.5 text-xs font-semibold text-background disabled:opacity-50">
            Save as known
          </button>
          <button type="button" onClick={() => setForm(false)} className="rounded-md border px-3 py-1.5 text-xs">
            Cancel
          </button>
          <p className="w-full text-xs text-muted-foreground">It comes back as active if its details change{until ? " or after that date" : ""}.</p>
        </div>
      )}
      {error && <p className="mt-1 text-xs text-rose-700 dark:text-rose-400">{error}</p>}
    </li>
  );
}

/** A list of issues with the filter applied (the filter tabs are placed by the page). */
export function IssueList({
  issues,
  site,
  api,
  filter,
  emptyText = "No issues.",
}: {
  issues: SiteIssue[];
  site: string;
  api: KnownIssuesApi | null;
  filter: IssueFilter;
  emptyText?: string;
}) {
  const withKnown = issues.map(i => ({ issue: i, known: api ? api.find(site, i) : null }));
  const shown = withKnown.filter(x => (filter === "all" ? true : filter === "known" ? !!x.known : !x.known));
  if (shown.length === 0) return <p className="text-sm text-muted-foreground">{filter === "known" ? "No known issues." : emptyText}</p>;
  return (
    <ul className="space-y-2">
      {shown.map(x => (
        <IssueCard key={x.issue.key} issue={x.issue} site={site} known={x.known} api={api} />
      ))}
    </ul>
  );
}

/** How many of these issues are active and how many known */
export function issueCounts(issues: SiteIssue[], site: string, api: KnownIssuesApi | null) {
  let active = 0;
  let known = 0;
  for (const i of issues) {
    if (api?.find(site, i)) known++;
    else active++;
  }
  return { active, known };
}
