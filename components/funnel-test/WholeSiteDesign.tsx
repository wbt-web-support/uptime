"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Monitor, Smartphone } from "lucide-react";
import { createClient } from "@/utils/supabase/client";
import { apiErrorMessage } from "@/utils/api-error";
import { catalogEntry, DESIGN_CODE, WHO_LABEL } from "@/tester/src/issueCatalog";

// The whole-website design check on the website page (inside "Design check"):
// every page of the website, on mobile and desktop. Results are grouped two ways:
//   - repeated problems: the same thing on several pages, shown once with its pages
//   - by page: each page with its own notes and screenshots
// Notes only: they never fail a test. The check never fills in or sends anything.

type Device = "mobile" | "desktop";

interface Finding {
  kind: string;
  text: string;
  key: string;
}
interface PageResult {
  url: string;
  path: string;
  title: string;
  key: boolean;
  viewports: Partial<Record<Device, { ok: boolean; error: string | null; findings: Finding[]; screenshot: string | null; ai: string }>>;
}
/** One page of the website in the "pages checked" list (tester/src/siteCheck.ts) */
export interface CoverageRow {
  url: string;
  path: string;
  title: string;
  status: "checked" | "failed" | "not checked";
  result: string;
  reason: string;
  foundIn: ("sitemap" | "links")[];
}
export interface SiteReport {
  site: string;
  maxPages?: number;
  // Every page found, checked or not, with the reason when not (older reports have none)
  coverage?: CoverageRow[];
  coverageCounts?: { found: number; checked: number; failed: number; notChecked: number };
  finishedAt: string;
  source: "sitemap" | "links";
  pages: PageResult[];
  // code: the issue-catalog code (older reports have none; it is worked out from kind)
  problems: { key: string; kind: string; code?: string; text: string; pages: { path: string; viewport: Device }[]; screenshot: string | null }[];
  aiReviews: { reviewed: number; cached: number; skipped: number };
  stopped: boolean;
}
interface Job {
  status: "running" | "done" | "failed";
  messages: string[];
  error?: string;
  saved?: boolean;
}

const KIND_LABEL: Record<string, string> = {
  overflow: "Wider than the screen",
  "small-tap": "Small tap target",
  "small-text": "Small text",
  "clipped-text": "Text cut off",
  overlap: "Text overlapping",
  "broken-image": "Broken image",
  "console-error": "Console error",
  "broken-link": "Broken link",
  ai: "AI note",
};

const shot = (p: string) => `/api/funnels/screenshot?path=${encodeURIComponent(p)}`;
const SHOWN_AT_FIRST = 8;

/** Starts the check and follows it; loads the latest saved result. */
export function useSiteCheck(funnelId: string | null) {
  const supabase = useMemo(() => createClient(), []);
  const [report, setReport] = useState<SiteReport | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState("");

  const loadReport = useCallback(async () => {
    if (!funnelId) return;
    const { data } = await supabase
      .from("funnel_reports")
      .select("report, created_at")
      .eq("funnel_id", funnelId)
      .eq("kind", "site_ui")
      .order("created_at", { ascending: false })
      .limit(1);
    const row = data?.[0];
    setReport((row?.report as SiteReport) ?? null);
    setCheckedAt(row?.created_at ?? null);
  }, [supabase, funnelId]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  // A check already running (started earlier, maybe from another tab): follow it
  useEffect(() => {
    if (!funnelId) return;
    fetch(`/api/funnels/site-check?funnelId=${encodeURIComponent(funnelId)}`)
      .then(r => r.json())
      .then(b => b.job?.status === "running" && setJob(b.job))
      .catch(() => {});
  }, [funnelId]);

  const running = job?.status === "running";
  useEffect(() => {
    if (!running || !funnelId) return;
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`/api/funnels/site-check?funnelId=${encodeURIComponent(funnelId)}`);
        const body = await res.json();
        if (cancelled) return;
        if (!res.ok) throw new Error(body.error);
        setJob(body.job);
        if (body.job?.status !== "running") {
          if (body.job?.status === "failed") setError(`The website check stopped: ${body.job.error ?? "unknown reason"}`);
          await loadReport();
        }
      } catch (err) {
        if (!cancelled) setError(apiErrorMessage(err));
      }
    }, 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [running, funnelId, loadReport]);

  const start = async () => {
    if (!funnelId) return;
    if (!window.confirm("Check the design of the whole website?\n\nEvery page found (up to 30) is opened on mobile and desktop. Nothing is clicked, filled in or sent. It takes a few minutes; you can close this page meanwhile.")) return;
    setError("");
    try {
      const res = await fetch("/api/funnels/site-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ funnelId }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      setJob(body.job);
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  };

  return { report, checkedAt, job, running, error, start, reload: loadReport };
}

export function WholeSiteResults({ report, checkedAt, job, error }: { report: SiteReport | null; checkedAt: string | null; job: Job | null; error: string }) {
  const [showAllProblems, setShowAllProblems] = useState(false);
  const [openPage, setOpenPage] = useState<string | null>(null);
  const [openWhy, setOpenWhy] = useState<string | null>(null);

  if (!report && job?.status !== "running" && !error) return null;

  return (
    <div className="mt-6 overflow-hidden rounded-xl border bg-card">
      <div className="border-b px-5 py-3">
        <span className="font-semibold">Whole website</span>
        {report && (
          <span className="ml-2 text-xs text-muted-foreground">
            {report.pages.length} page{report.pages.length === 1 ? "" : "s"} from {report.source === "sitemap" ? "sitemap.xml" : "the website's links"}
            {checkedAt && <> · checked {new Date(checkedAt).toLocaleString()}</>}
            {report.stopped && <> · stopped early</>}
          </span>
        )}
      </div>
      {job?.status === "running" && (
        <p className="border-b bg-blue-50/60 px-5 py-2 text-sm text-blue-800 dark:bg-blue-950/30 dark:text-blue-300">
          Checking the whole website… {job.messages.at(-1) ?? ""}
        </p>
      )}
      {error && <p className="border-b px-5 py-2 text-sm text-red-600 dark:text-red-400">{error}</p>}

      {report && (
        <>
          <div className="px-5 py-3">
            <h3 className="mb-1 text-sm font-semibold">Problems on several pages</h3>
            {report.problems.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing noticed on any page.</p>
            ) : (
              <ul className="divide-y">
                {(showAllProblems ? report.problems : report.problems.slice(0, SHOWN_AT_FIRST)).map(p => {
                  const paths = Array.from(new Set(p.pages.map(x => x.path)));
                  const devices = Array.from(new Set(p.pages.map(x => x.viewport)));
                  return (
                    <li key={p.key} className="flex gap-4 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-foreground">
                          <span className="mr-2 rounded bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">{KIND_LABEL[p.kind] ?? p.kind}</span>
                          {p.text}
                        </p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          On {paths.length} page{paths.length === 1 ? "" : "s"} ({devices.join(" and ")}): {paths.slice(0, 6).join(", ")}
                          {paths.length > 6 ? ` and ${paths.length - 6} more` : ""}
                        </p>
                        <ProblemWhy code={p.code ?? (DESIGN_CODE as Record<string, string>)[p.kind] ?? "DESIGN_AI_NOTE"} open={openWhy === p.key} onToggle={() => setOpenWhy(openWhy === p.key ? null : p.key)} />
                      </div>
                      {p.screenshot && (
                        <a href={shot(p.screenshot)} target="_blank" rel="noopener noreferrer" className="shrink-0" title="Open the screenshot">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={shot(p.screenshot)} alt="Screenshot" loading="lazy" className="h-16 w-24 rounded border object-cover object-top" />
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {report.problems.length > SHOWN_AT_FIRST && (
              <button type="button" onClick={() => setShowAllProblems(s => !s)} className="mt-1 text-sm font-medium text-brand hover:underline">
                {showAllProblems ? "Show fewer" : `Show all ${report.problems.length}`}
              </button>
            )}
          </div>

          <div className="border-t px-5 py-3">
            <h3 className="mb-1 text-sm font-semibold">By page</h3>
            <ul className="divide-y">
              {report.pages.map(p => {
                const count = (d: Device) => p.viewports[d]?.findings.length ?? 0;
                const open = openPage === p.url;
                return (
                  <li key={p.url} className="py-2">
                    <button type="button" onClick={() => setOpenPage(open ? null : p.url)} className="flex w-full items-center gap-3 text-left text-sm">
                      {open ? <ChevronUp className="h-4 w-4 shrink-0" /> : <ChevronDown className="h-4 w-4 shrink-0" />}
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {p.path}
                        {p.title && <span className="ml-2 font-normal text-muted-foreground">{p.title}</span>}
                      </span>
                      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                        <Smartphone className="h-3.5 w-3.5" /> {p.viewports.mobile?.ok === false ? "didn't open" : count("mobile")}
                      </span>
                      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                        <Monitor className="h-3.5 w-3.5" /> {p.viewports.desktop?.ok === false ? "didn't open" : count("desktop")}
                      </span>
                    </button>
                    {open && (
                      <div className="mt-2 grid gap-3 md:grid-cols-2">
                        {(["mobile", "desktop"] as Device[]).map(d => {
                          const v = p.viewports[d];
                          if (!v) return null;
                          return (
                            <div key={d} className="rounded-lg border p-3">
                              <p className="mb-1 text-xs font-semibold">{d === "mobile" ? "Mobile" : "Desktop"}</p>
                              {v.error && <p className="text-sm text-red-600 dark:text-red-400">The page didn&apos;t open: {v.error}</p>}
                              {v.screenshot && (
                                <a href={shot(v.screenshot)} target="_blank" rel="noopener noreferrer" title="Open the screenshot">
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img src={shot(v.screenshot)} alt={`${p.path} on ${d}`} loading="lazy" className={`mb-2 rounded border object-cover object-top ${d === "mobile" ? "h-40 w-20" : "h-28 w-44"}`} />
                                </a>
                              )}
                              {v.findings.length === 0 && !v.error ? (
                                <p className="text-sm text-muted-foreground">Nothing noticed.</p>
                              ) : (
                                <ul className="space-y-0.5 text-sm">
                                  {v.findings.map((f, i) => (
                                    <li key={i}>
                                      <span className="text-xs font-medium text-muted-foreground">{KIND_LABEL[f.kind] ?? f.kind}:</span> {f.text}
                                    </li>
                                  ))}
                                </ul>
                              )}
                              {v.ai === "budget" && <p className="mt-1 text-xs text-muted-foreground">No AI review this time (the AI budget for one check was used up).</p>}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="mt-2 text-xs text-muted-foreground">
              Checked in code on every page; the AI looked at key pages and pages with notes ({report.aiReviews.reviewed} new review
              {report.aiReviews.reviewed === 1 ? "" : "s"}, {report.aiReviews.cached} unchanged page{report.aiReviews.cached === 1 ? "" : "s"} not reviewed again). Suggestions only: they never fail a test.
            </p>
          </div>
        </>
      )}
    </div>
  );
}

// "Why / what to do" for one repeated design problem, from the issue catalog.
function ProblemWhy({ code, open, onToggle }: { code: string; open: boolean; onToggle: () => void }) {
  const entry = catalogEntry(code);
  return (
    <div className="mt-1">
      <button type="button" onClick={onToggle} className="text-xs font-medium text-brand hover:underline">
        {open ? "Hide why" : "Why and what to do"}
      </button>
      {open && (
        <div className="mt-1 space-y-1 rounded-md bg-muted/50 p-2 text-xs">
          <p>
            <span className="font-semibold">Why this happened: </span>
            {entry.why}
          </p>
          <div>
            <span className="font-semibold">What to do:</span>
            <ol className="ml-4 list-decimal">
              {entry.steps.map((st, i) => (
                <li key={i}>{st}</li>
              ))}
            </ol>
          </div>
          <p>
            <span className="font-semibold">Who does it: </span>
            {WHO_LABEL[entry.who]}
          </p>
        </div>
      )}
    </div>
  );
}
