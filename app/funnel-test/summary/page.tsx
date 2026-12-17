"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { createClient } from "@/utils/supabase/client";
import { Skeleton } from "@/components/ui/skeleton";
import { ArrowLeft, CheckCircle2, XCircle } from "lucide-react";
import { isChooserFunnel } from "@/utils/funnel-discovery";
import { useKnownIssues } from "@/utils/known-issues";
import { countIssues, deviceIssues, type DeviceResultLike, type SiteIssue } from "@/utils/site-issues";
import { readinessItems, type QaStatus, type ReadyItem } from "@/utils/readiness";
import { catalogEntry, WHO_LABEL } from "@/tester/src/issueCatalog";

// Site-wide summary: one row per website with
//   - active issues (not marked as known; Info notes not counted)
//   - known issues (marked as known and still quiet)
//   - red items of the "Ready for real test?" checklist
// It uses the same helpers as the website page, so the numbers match it.
// Nothing here runs a test or changes anything.

type Device = "mobile" | "desktop";
const DEVICES: Device[] = ["mobile", "desktop"];

interface Funnel {
  id: string;
  name: string;
  url: string;
  test_status: string | null;
  test_results: Partial<Record<Device, DeviceResultLike>> | null;
  test_enabled?: boolean | null;
}

interface SiteRow {
  host: string;
  /** Every funnel of the website: the website check is saved under one of them */
  allIds: string[];
  name: string;
  funnels: Funnel[];
  issues: SiteIssue[];
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return url;
  }
};
const isHomepage = (url: string) => {
  try {
    return new URL(url).pathname.replace(/\/+$/, "") === "";
  } catch {
    return false;
  }
};
const serviceLabel = (f: Funnel) =>
  isHomepage(f.url) ? "Landing page funnel" : f.name.includes(" - ") ? f.name.split(" - ").slice(1).join(" - ") : f.name;

// Same rule as the website page: the bare homepage only counts when there's nothing more specific,
// and switched-off funnels don't count
function testedFunnels(all: Funnel[]): Funnel[] {
  const specific = all.filter(f => !isHomepage(f.url) && !isChooserFunnel(f));
  const listed = specific.length > 0 ? specific : all.filter(f => !isChooserFunnel(f));
  return listed.filter(f => f.test_enabled !== false);
}

// "28 of 41" from the website's latest check
function pagesCell(ids: string[], counts: Record<string, { found: number; checked: number } | null>) {
  const id = Object.keys(counts).find(i => ids.includes(i)); // newest first
  if (!id) return <span className="text-muted-foreground">Not yet</span>;
  const c = counts[id];
  if (!c) return <span className="text-muted-foreground">Run again to list</span>;
  return <span className={c.checked < c.found ? "text-amber-700 dark:text-amber-400" : "text-green-700 dark:text-green-400"}>{c.checked} of {c.found}</span>;
}

export default function FunnelSummaryPage() {
  const supabase = useMemo(() => createClient(), []);
  const [funnels, setFunnels] = useState<Funnel[] | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState<QaStatus | null>(null);
  const [statusError, setStatusError] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const known = useKnownIssues(null);
  // Latest website check per funnel it was saved under: pages found and checked
  const [pageCounts, setPageCounts] = useState<Record<string, { found: number; checked: number } | null>>({});

  useEffect(() => {
    supabase
      .from("funnels")
      .select("*")
      .order("name", { ascending: true })
      .then(({ data, error: e }) => {
        if (e) setError(e.message);
        else setFunnels((data ?? []) as Funnel[]);
      });
    // Only the counts, not the whole (large) reports. Checks from before the pages-checked
    // list have no counts: shown as "Run again"
    supabase
      .from("funnel_reports")
      .select("funnel_id, created_at, counts:report->coverageCounts")
      .eq("kind", "site_ui")
      .order("created_at", { ascending: false })
      .limit(500)
      .then(({ data }) => {
        const latest: Record<string, { found: number; checked: number } | null> = {};
        for (const r of (data ?? []) as any[]) if (!(r.funnel_id in latest)) latest[r.funnel_id] = r.counts ?? null;
        setPageCounts(latest);
      });
    // The QA set-up status is the same call the website page makes; it never returns secrets
    fetch("/api/funnels/qa/status")
      .then(async res => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`);
        setStatus(body as QaStatus);
      })
      .catch(err => setStatusError(err instanceof Error ? err.message : String(err)));
  }, [supabase]);

  const sites: SiteRow[] = useMemo(() => {
    if (!funnels) return [];
    const byHost = new Map<string, Funnel[]>();
    for (const f of funnels) {
      const h = hostOf(f.url);
      if (!byHost.has(h)) byHost.set(h, []);
      byHost.get(h)!.push(f);
    }
    return Array.from(byHost.entries())
      .map(([host, all]) => {
        const tested = testedFunnels(all);
        const home = all.find(f => isHomepage(f.url));
        const issues = tested.flatMap(f =>
          f.test_status === "running" ? [] : DEVICES.flatMap(d => deviceIssues(f.test_results?.[d], d, { id: f.id, label: serviceLabel(f) }))
        );
        return { host, allIds: all.map(f => f.id), name: home?.name ?? all[0].name.split(" - ")[0] ?? host, funnels: tested, issues };
      })
      .filter(s => s.funnels.length > 0);
  }, [funnels]);

  const rows = useMemo(
    () =>
      sites
        .map(s => {
          const isKnown = (i: SiteIssue) => !!known.find(s.host, i);
          const counts = countIssues(s.issues, isKnown);
          const ready = status ? readinessItems(status, s.host, s.funnels.map(f => f.url)) : [];
          const red = ready.filter(i => !i.ok);
          const activeIssues = s.issues.filter(i => !isKnown(i) && i.severity !== "Info");
          return { ...s, counts, red, activeIssues };
        })
        // Most work first: active issues, then red items, then name
        .sort((a, b) => b.counts.active - a.counts.active || b.red.length - a.red.length || a.host.localeCompare(b.host)),
    [sites, known, status]
  );

  const totals = rows.reduce(
    (t, r) => ({ active: t.active + r.counts.active, known: t.known + r.counts.known, red: t.red + r.red.length, ready: t.ready + (status && r.red.length === 0 ? 1 : 0) }),
    { active: 0, known: 0, red: 0, ready: 0 }
  );

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <Link href="/funnel-test" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Funnel Test
      </Link>
      <h1 className="text-2xl font-bold">All websites: summary</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        For each website: issues still to fix, issues marked as known, and what is still red before a real test submission.
      </p>

      {known.missingTable && (
        <p className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          Known issues can&apos;t be saved yet: run migrations/add_funnel_known_issues.sql in the Supabase SQL Editor.
        </p>
      )}
      {statusError && (
        <p className="mt-3 rounded-md border px-3 py-2 text-sm text-muted-foreground">
          Couldn&apos;t check the test set-up ({statusError}), so the checklist column is empty. Is the tester running?
        </p>
      )}
      {error && <p className="mt-3 text-sm text-red-600 dark:text-red-400">{error}</p>}

      {!funnels && !error ? (
        <div className="mt-6 space-y-2">
          {[0, 1, 2, 3].map(i => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : (
        <>
          <div className="mt-5 flex flex-wrap gap-3">
            <Tile label="Websites" value={rows.length} />
            <Tile label="Active issues" value={totals.active} className={totals.active ? "text-red-600 dark:text-red-400" : ""} />
            <Tile label="Known issues (quiet)" value={totals.known} className="text-muted-foreground" />
            <Tile label="Red checklist items" value={totals.red} className={totals.red ? "text-amber-600 dark:text-amber-400" : ""} />
            <Tile label="Ready for real test" value={status ? totals.ready : 0} className={totals.ready ? "text-green-600 dark:text-green-400" : ""} />
          </div>

          <div className="mt-5 overflow-x-auto rounded-xl border bg-card">
            <table className="w-full text-sm">
              <thead className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-4 py-2 font-medium">Website</th>
                  <th className="px-4 py-2 font-medium">Active issues</th>
                  <th className="px-4 py-2 font-medium">Known</th>
                  <th className="px-4 py-2 font-medium">Pages checked</th>
                  <th className="px-4 py-2 font-medium">Ready for real test?</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-muted-foreground">
                      No websites with funnels yet.
                    </td>
                  </tr>
                )}
                {rows.map(r => {
                  const isOpen = open === r.host;
                  return (
                    <tr key={r.host} className="align-top">
                      <td className="px-4 py-3">
                        <Link href={`/funnel-test/site/${encodeURIComponent(r.host)}`} className="font-medium hover:underline">
                          {r.name}
                        </Link>
                        <div className="text-xs text-muted-foreground">
                          {r.host} · {r.funnels.length} funnel{r.funnels.length === 1 ? "" : "s"}
                        </div>
                        {isOpen && <SiteDetails issues={r.activeIssues} red={r.red} />}
                      </td>
                      <td className="px-4 py-3">
                        {r.counts.active > 0 ? (
                          <button type="button" onClick={() => setOpen(isOpen ? null : r.host)} className="font-semibold text-red-600 hover:underline dark:text-red-400">
                            {r.counts.active} issue{r.counts.active === 1 ? "" : "s"}
                          </button>
                        ) : (
                          <span className="text-green-700 dark:text-green-400">None</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">{r.counts.known || "-"}</td>
                      <td className="px-4 py-3">{pagesCell(r.allIds, pageCounts)}</td>
                      <td className="px-4 py-3">
                        {!status ? (
                          <span className="text-muted-foreground">{statusError ? "Couldn't check" : "Checking..."}</span>
                        ) : r.red.length === 0 ? (
                          <span className="inline-flex items-center gap-1 text-green-700 dark:text-green-400">
                            <CheckCircle2 className="h-4 w-4" /> Yes: all green
                          </span>
                        ) : (
                          <button type="button" onClick={() => setOpen(isOpen ? null : r.host)} className="inline-flex items-center gap-1 text-amber-700 hover:underline dark:text-amber-400">
                            <XCircle className="h-4 w-4" /> No: {r.red.length} red item{r.red.length === 1 ? "" : "s"}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Click a count to see the details here. To mark an issue as known, or to see the full explanation, open the website page.
          </p>
        </>
      )}
    </div>
  );
}

function Tile({ label, value, className = "" }: { label: string; value: number; className?: string }) {
  return (
    <div className="min-w-[140px] flex-1 rounded-lg border bg-background p-4">
      <div className={`text-2xl font-bold ${className}`}>{value}</div>
      <div className="mt-0.5 text-xs text-muted-foreground">{label}</div>
    </div>
  );
}

// The active issues and red checklist items of one website, short form
function SiteDetails({ issues, red }: { issues: SiteIssue[]; red: ReadyItem[] }) {
  return (
    <div className="mt-3 space-y-3 rounded-lg border bg-muted/20 p-3 text-xs">
      {issues.length > 0 && (
        <div>
          <p className="mb-1 font-semibold">Active issues</p>
          <ul className="space-y-1">
            {issues.map(i => (
              <li key={i.key}>
                <span className="mr-1 rounded bg-muted px-1 py-0.5 font-medium">{i.severity}</span>
                {i.title}
                <span className="text-muted-foreground">
                  {" "}
                  · {i.funnelLabel} ({i.device}) · {WHO_LABEL[i.who]}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {red.length > 0 && (
        <div>
          <p className="mb-1 font-semibold">Red before a real test</p>
          <ul className="space-y-1">
            {red.map(item => {
              const who = item.issueCode ? WHO_LABEL[catalogEntry(item.issueCode).who] : "";
              return (
                <li key={item.key}>
                  {item.label}
                  {item.note && <span className="text-muted-foreground"> · {item.note}</span>}
                  {who && <span className="text-muted-foreground"> · {who}</span>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
