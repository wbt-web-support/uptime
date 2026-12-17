"use client";

import { useEffect, useMemo, useState } from "react";
import { Monitor, RefreshCw, Smartphone } from "lucide-react";
import { createClient } from "@/utils/supabase/client";
import { useSiteCheck, WholeSiteResults } from "@/components/funnel-test/WholeSiteDesign";

// The design ("UI") notes for one website: what the AI said about how the pages look -
// buttons that blend in, text too small to read, buttons too small to tap. They come
// from two places that are already checked on every test:
//   - the landing page check (the homepage, where the "Get a quote" buttons are)
//   - every step of the quote form, on each device
// They are opinions from screenshots, not faults, so they never make a test fail.

type Device = "mobile" | "desktop";
const DEVICES: Device[] = ["mobile", "desktop"];

export interface DesignFunnel {
  id: string;
  label: string;
  test_results: Partial<Record<Device, { report_id?: string | null } | undefined>> | null;
  ui_results: Partial<Record<Device, { ui_issues?: string[]; report_id?: string | null; error?: string | null } | undefined>> | null;
  ui_checked_at: string | null;
  test_finished_at: string | null;
}

// One thing on the page and everything said about it
interface Note {
  key: string;
  subject: string;
  where: string[];
  notes: string[];
  screenshot: string | null;
}

// Longer lists show the most repeated first and the rest on request
const SHOWN_AT_FIRST = 6;

const shot = (path: string) => `/api/funnels/screenshot?path=${encodeURIComponent(path)}`;

// Notes about the same button are put together: "The 'Submit' button blends in..." and
// "The 'Submit' button has poor contrast" are one item, "Submit button"
function subjectOf(note: string): { key: string; subject: string } {
  // A quote mark inside a word ("Let's") isn't a quote
  const quoted = note.match(/(?<![A-Za-z])['"‘“]([^"“”]{1,40}?)['"’”](?![A-Za-z])\s*(button|link|text|field|heading|image|banner|logo|checkbox)?/i);
  if (quoted) {
    const kind = (quoted[2] ?? "").toLowerCase();
    const subject = `"${quoted[1].trim()}"${kind ? ` ${kind}` : ""}`;
    return { key: subject.toLowerCase(), subject };
  }
  return { key: note.toLowerCase(), subject: note };
}

function group(items: { note: string; where: string; screenshot: string | null }[]): Note[] {
  const byKey = new Map<string, Note>();
  for (const it of items) {
    const { key, subject } = subjectOf(it.note);
    const n = byKey.get(key) ?? { key, subject, where: [], notes: [], screenshot: null };
    if (!n.where.includes(it.where)) n.where.push(it.where);
    if (subject !== it.note && !n.notes.includes(it.note)) n.notes.push(it.note);
    n.screenshot ??= it.screenshot;
    byKey.set(key, n);
  }
  // Mentioned most often first
  return Array.from(byKey.values()).sort((a, b) => b.where.length - a.where.length);
}

// "Quote form step 9", "Quote form step 10" -> "Quote form steps 9, 10"
function whereText(where: string[]): string {
  const steps = where.map(w => w.match(/^(.*) step (\d+)$/)).filter((m): m is RegExpMatchArray => !!m);
  const other = where.filter(w => !/ step \d+$/.test(w));
  const byFunnel = new Map<string, string[]>();
  for (const m of steps) byFunnel.set(m[1], [...(byFunnel.get(m[1]) ?? []), m[2]]);
  const parts = Array.from(byFunnel, ([f, s]) => `${f} step${s.length > 1 ? "s" : ""} ${s.join(", ")}`);
  return [...other, ...parts].join(" · ");
}

export function DesignCheck({
  funnels,
  landing,
  checking,
  canCheck,
  onCheckLanding,
  siteFunnelId = null,
}: {
  // The funnels whose quote form steps are shown
  funnels: DesignFunnel[];
  // The funnel whose landing page check is the latest
  landing: DesignFunnel | null;
  checking: boolean;
  canCheck: boolean;
  onCheckLanding: () => void;
  // The funnel the whole-website check is saved under (the website's landing funnel)
  siteFunnelId?: string | null;
}) {
  const site = useSiteCheck(siteFunnelId);
  const supabase = useMemo(() => createClient(), []);
  // Saved reports, by id: each form step's notes and screenshot, the landing page's screenshot
  const [reports, setReports] = useState<Record<string, any>>({});
  const [failed, setFailed] = useState(false);
  const [showAll, setShowAll] = useState<Record<Device, boolean>>({ mobile: false, desktop: false });

  const ids = useMemo(() => {
    const out = new Set<string>();
    for (const f of funnels) for (const d of DEVICES) if (f.test_results?.[d]?.report_id) out.add(f.test_results[d]!.report_id!);
    for (const d of DEVICES) if (landing?.ui_results?.[d]?.report_id) out.add(landing.ui_results[d]!.report_id!);
    return Array.from(out).sort();
  }, [funnels, landing]);
  const idKey = ids.join(",");

  useEffect(() => {
    if (!idKey) return;
    let cancelled = false;
    // Only the parts needed here, not the whole report (a few KB instead of ~100 KB)
    supabase
      .from("funnel_reports")
      .select("id, steps:report->steps, screenshot:report->screenshot")
      .in("id", idKey.split(","))
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          setFailed(true);
          return;
        }
        setReports(Object.fromEntries((data ?? []).map(r => [r.id, r])));
      });
    return () => {
      cancelled = true;
    };
  }, [supabase, idKey]);

  const perDevice = (d: Device): Note[] => {
    const items: { note: string; where: string; screenshot: string | null }[] = [];
    const ui = landing?.ui_results?.[d];
    if (ui && !ui.error) {
      const landingShot = ui.report_id ? (reports[ui.report_id]?.screenshot as string | null) ?? null : null;
      for (const note of ui.ui_issues ?? []) items.push({ note, where: "Landing page", screenshot: landingShot });
    }
    for (const f of funnels) {
      const id = f.test_results?.[d]?.report_id;
      const steps = id ? reports[id]?.steps : null;
      if (!Array.isArray(steps)) continue;
      const name = funnels.length > 1 ? `${f.label} quote form` : "Quote form";
      for (const s of steps) {
        for (const note of Array.isArray(s?.uiIssues) ? s.uiIssues : []) {
          items.push({ note: String(note), where: `${name} step ${s.stepNumber}`, screenshot: typeof s.screenshot === "string" ? s.screenshot : null });
        }
      }
    }
    return group(items);
  };

  const anyChecked = !!landing || funnels.some(f => DEVICES.some(d => f.test_results?.[d]?.report_id));

  return (
    <section className="mb-10">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div>
          <h2 className="text-lg font-semibold">Design check</h2>
          <p className="text-sm text-muted-foreground">
            What the AI noticed about how the pages look on each device. Suggestions only: they never fail a test.
          </p>
        </div>
        <button
          type="button"
          onClick={onCheckLanding}
          disabled={!canCheck || checking}
          title="Opens the landing page on mobile and desktop and checks its design and quote buttons. Nothing is filled in or sent. The quote form's design is checked on every test."
          className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${checking ? "animate-spin motion-reduce:animate-none" : ""}`} />
          {checking ? "Checking the landing page…" : "Check landing page design"}
        </button>
        {siteFunnelId && (
          <button
            type="button"
            onClick={() => void site.start()}
            disabled={site.running}
            title="Finds the website's pages (sitemap.xml or its links, up to 30) and checks each one on mobile and desktop. Nothing is clicked, filled in or sent."
            className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${site.running ? "animate-spin motion-reduce:animate-none" : ""}`} />
            {site.running ? "Checking the whole website…" : "Check whole website design"}
          </button>
        )}
      </div>
      {failed ? (
        <p className="rounded-xl border p-4 text-sm text-muted-foreground">Couldn&apos;t load the saved reports. Reload the page to try again.</p>
      ) : !anyChecked ? (
        <p className="rounded-xl border p-4 text-sm text-muted-foreground">Not checked yet - it runs with every test.</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {DEVICES.map(d => {
            const notes = perDevice(d);
            const Icon = d === "mobile" ? Smartphone : Monitor;
            return (
              <div key={d} className="overflow-hidden rounded-xl border bg-card">
                <div className="flex items-center gap-2 border-b px-5 py-3">
                  <Icon className="h-4 w-4 text-muted-foreground" />
                  <span className="font-semibold">{d === "mobile" ? "Mobile" : "Desktop"}</span>
                  <span className="ml-auto text-xs font-medium text-muted-foreground">
                    {notes.length === 0 ? "Nothing noticed" : `${notes.length} thing${notes.length === 1 ? "" : "s"} to look at`}
                  </span>
                </div>
                {notes.length === 0 ? (
                  <p className="px-5 py-4 text-sm text-muted-foreground">No design problems noticed on the pages checked.</p>
                ) : (
                  <ul className="divide-y">
                    {(showAll[d] ? notes : notes.slice(0, SHOWN_AT_FIRST)).map(n => (
                      <li key={n.key} className="flex gap-4 px-5 py-3">
                        <div className="min-w-0 flex-1">
                          <p className="font-medium text-foreground">{n.subject}</p>
                          {n.notes.slice(0, 3).map(t => (
                            <p key={t} className="mt-0.5 text-sm text-muted-foreground">{t}</p>
                          ))}
                          <p className="mt-1 text-xs text-muted-foreground">{whereText(n.where)}</p>
                        </div>
                        {n.screenshot && (
                          <a href={shot(n.screenshot)} target="_blank" rel="noopener noreferrer" className="shrink-0" title="Open the screenshot">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={shot(n.screenshot)}
                              alt={`Screenshot: ${whereText(n.where.slice(0, 1))}`}
                              loading="lazy"
                              className={`rounded border object-cover object-top ${d === "mobile" ? "h-24 w-12" : "h-16 w-24"}`}
                            />
                          </a>
                        )}
                      </li>
                    ))}
                    {notes.length > SHOWN_AT_FIRST && (
                      <li className="px-5 py-2.5">
                        <button
                          type="button"
                          onClick={() => setShowAll(prev => ({ ...prev, [d]: !prev[d] }))}
                          className="text-sm font-medium text-brand hover:underline"
                        >
                          {showAll[d] ? "Show fewer" : `Show all ${notes.length}`}
                        </button>
                      </li>
                    )}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}
      <WholeSiteResults report={site.report} checkedAt={site.checkedAt} job={site.job} error={site.error} />
    </section>
  );
}
