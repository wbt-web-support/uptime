"use client";

import { useMemo, useRef, useState } from "react";
import { ChevronDown, Download, Loader2, PlayCircle, Square } from "lucide-react";
import { createClient } from "@/utils/supabase/client";
import { apiErrorMessage } from "@/utils/api-error";
import type { SiteIssue } from "@/utils/site-issues";
import { buildQaReport, qaReportHtml, type QaFunnelInput, type QaReportDoc } from "@/utils/qa-report";
import { useSiteCheck } from "@/components/funnel-test/WholeSiteDesign";

// "Full QA report" on the website page: pages checked or not (and why), every quote form
// test case, the prices against the API, bugs, what was not checked, and what to fix
// first. Built from saved results only, so it always shows the latest of each part.

interface ReportFunnel {
  id: string;
  label: string;
  url: string;
  test_status: string | null;
  test_finished_at: string | null;
  // The saved per-device results (form_cases and pricing are read from here)
  test_results: Partial<Record<"mobile" | "desktop", any>> | null;
  issues: SiteIssue[];
}

const TONE: Record<string, string> = {
  PASS: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300",
  checked: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300",
  FAIL: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  failed: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  Critical: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  High: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  SUSPICIOUS: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
};
const Tag = ({ v }: { v: string }) => (
  <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${TONE[v] ?? "bg-muted text-muted-foreground"}`}>{v}</span>
);

function Section({ title, count, children, open = false }: { title: string; count?: string; children: React.ReactNode; open?: boolean }) {
  return (
    <details open={open} className="group border-t">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-medium">
        <ChevronDown className="h-4 w-4 -rotate-90 transition-transform group-open:rotate-0" aria-hidden />
        {title}
        {count && <span className="text-xs font-normal text-muted-foreground">{count}</span>}
      </summary>
      <div className="px-4 pb-4">{children}</div>
    </details>
  );
}

function Table({ head, rows, empty }: { head: string[]; rows: React.ReactNode[][]; empty: string }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-left text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>{head.map((h) => <th key={h} className="border-b px-2 py-2 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b align-top last:border-0">
              {r.map((c, j) => <td key={j} className="break-words px-2 py-2">{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const money = (n: number | null) => (n === null ? "-" : `£${n.toLocaleString("en-GB", { maximumFractionDigits: 2 })}`);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A screenshot as a small picture inside the HTML file
async function smallImage(path: string): Promise<string | null> {
  try {
    const res = await fetch(`/api/funnels/screenshot?path=${encodeURIComponent(path)}`);
    if (!res.ok) return null;
    const bmp = await createImageBitmap(await res.blob());
    const w = Math.min(360, bmp.width);
    const h = Math.min(640, Math.round((bmp.height * w) / bmp.width));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, bmp.width, (bmp.width * h) / w, 0, 0, w, h);
    return canvas.toDataURL("image/jpeg", 0.7);
  } catch {
    return null;
  }
}

export default function FullQaReport({ host, siteFunnelId, funnels, isKnown, onChanged }: {
  host: string;
  /** The funnel the whole-website check is saved under */
  siteFunnelId: string | null;
  funnels: ReportFunnel[];
  isKnown: (i: SiteIssue) => boolean;
  /** Something was tested: reload the page's data */
  onChanged: () => void | Promise<void>;
}) {
  const site = useSiteCheck(siteFunnelId);
  const supabase = useMemo(() => createClient(), []);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const stopRef = useRef(false);

  const doc: QaReportDoc = useMemo(() => {
    const input: QaFunnelInput[] = funnels.map((f) => ({
      id: f.id,
      label: f.label,
      url: f.url,
      status: f.test_status,
      finishedAt: f.test_finished_at,
      devices: {
        mobile: f.test_results?.mobile ? { formCases: f.test_results.mobile.form_cases, pricing: f.test_results.mobile.pricing } : null,
        desktop: f.test_results?.desktop ? { formCases: f.test_results.desktop.form_cases, pricing: f.test_results.desktop.pricing } : null,
      },
      issues: f.issues,
    }));
    return buildQaReport({ host, site: site.report, siteCheckedAt: site.checkedAt, funnels: input, isKnown });
  }, [funnels, host, isKnown, site.report, site.checkedAt]);

  const post = async (url: string, body: unknown) => {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(res.status === 401 ? "Your session has expired. Please sign in again." : out.error || `The server answered ${res.status}`);
    return out;
  };

  const runAll = async () => {
    if (!siteFunnelId || progress) return;
    if (
      !window.confirm(
        `Run the full QA check of ${host}?\n\n1. Every page found (up to 30) is opened on mobile and desktop. Nothing is clicked or sent.\n2. Then ${funnels.length} quote funnel${funnels.length === 1 ? "" : "s"} ${funnels.length === 1 ? "is" : "are"} tested one at a time, on mobile and desktop. In safe mode no lead is created.\n\nKeep this page open until it ends: it starts each funnel after the one before.`
      )
    )
      return;
    stopRef.current = false;
    setError("");
    const total = 1 + funnels.length;
    try {
      setProgress(`1 of ${total}: checking the website's pages`);
      await post("/api/funnels/site-check", { funnelId: siteFunnelId });
      for (;;) {
        await pause(5000);
        const res = await fetch(`/api/funnels/site-check?funnelId=${encodeURIComponent(siteFunnelId)}`);
        const body = await res.json().catch(() => ({}));
        if (body.job?.status === "failed") throw new Error(`The website check failed: ${body.job.error ?? "unknown error"}`);
        if (!body.job || (body.job.status === "done" && body.job.saved)) break;
        const last = body.job.messages?.at?.(-1);
        if (last) setProgress(`1 of ${total}: checking the website's pages - ${last}`);
        if (stopRef.current) return;
      }
      await site.reload();
      for (let i = 0; i < funnels.length; i++) {
        if (stopRef.current) return;
        const f = funnels[i];
        setProgress(`${i + 2} of ${total}: testing ${f.label}`);
        // The server runs the test and saves it; this page only starts the next one
        await post("/api/funnels/test", { funnelId: f.id, viewports: ["mobile", "desktop"], landingCheck: true, withUiCheck: false, ignoreCooldown: true });
        await onChanged();
        for (;;) {
          await pause(6000);
          const { data } = await supabase.from("funnels").select("test_status").eq("id", f.id).maybeSingle();
          if (data && data.test_status !== "running") break;
        }
        await onChanged();
      }
    } catch (err) {
      setError(apiErrorMessage(err, "Full QA check"));
    } finally {
      setProgress(null);
      void onChanged();
    }
  };

  const saveHtml = async () => {
    setSaving(true);
    try {
      const images: Record<string, string> = {};
      const paths = Array.from(new Set(doc.bugs.filter((b) => !b.known && b.screenshot).map((b) => b.screenshot as string))).slice(0, 15);
      for (const p of paths) {
        const img = await smallImage(p);
        if (img) images[p] = img;
      }
      const url = URL.createObjectURL(new Blob([qaReportHtml(doc, images)], { type: "text/html" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `qa-report-${host}-${new Date().toISOString().slice(0, 10)}.html`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } finally {
      setSaving(false);
    }
  };

  const s = doc.summary;
  const overallTone = s.overall === "Looks good" ? "text-green-700 dark:text-green-400" : s.overall === "Not enough checked" ? "text-muted-foreground" : s.overall === "Needs fixing" ? "text-amber-700 dark:text-amber-400" : "text-red-700 dark:text-red-400";
  const tile = (label: string, value: React.ReactNode) => (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold">{value}</div>
    </div>
  );

  return (
    <section className="mb-10 rounded-xl border bg-card">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <h2 className="text-lg font-semibold">Full QA report</h2>
        <div className="ml-auto flex flex-wrap gap-2">
          <button type="button" onClick={saveHtml} disabled={saving} className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Download className="h-4 w-4" aria-hidden />} Save as HTML
          </button>
          {progress ? (
            <button type="button" onClick={() => { stopRef.current = true; }} className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted">
              <Square className="h-4 w-4" aria-hidden /> Stop after this part
            </button>
          ) : (
            <button type="button" onClick={runAll} disabled={!siteFunnelId || funnels.some((f) => f.test_status === "running")} className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground hover:opacity-90 disabled:opacity-50">
              <PlayCircle className="h-4 w-4" aria-hidden /> Run full QA check
            </button>
          )}
        </div>
      </div>
      {progress && (
        <p className="mx-4 mb-3 flex items-center gap-2 rounded-md bg-blue-50 px-3 py-2 text-sm text-blue-800 dark:bg-blue-950 dark:text-blue-200">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden /> {progress}
        </p>
      )}
      {error && <p className="mx-4 mb-3 text-sm text-red-700 dark:text-red-400">{error}</p>}

      <div className="px-4 pb-4">
        <p className="mb-3 text-sm">
          Overall: <span className={`font-semibold ${overallTone}`}>{s.overall}</span>. {s.why}
        </p>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {tile("Pages checked", s.pages ? `${s.pages.checked} of ${s.pages.found}` : "-")}
          {tile("Form checks", <>{s.form.pass} passed{s.form.fail ? <span className="text-red-700 dark:text-red-400">, {s.form.fail} failed</span> : null}</>)}
          {tile("Prices", doc.prices.length ? <>{s.prices.pass} right{s.prices.fail ? <span className="text-red-700 dark:text-red-400">, {s.prices.fail} wrong</span> : null}{s.prices.suspicious ? `, ${s.prices.suspicious} to check` : ""}</> : "none compared")}
          {tile("Bugs to fix", s.bugs.Critical + s.bugs.High + s.bugs.Medium + s.bugs.Low)}
        </div>
      </div>

      <Section title="What to fix first" count={`${doc.fixFirst.length}`} open>
        {doc.fixFirst.length ? (
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            {doc.fixFirst.map((f, i) => (
              <li key={i}>
                <Tag v={f.severity} /> {f.title}: {f.detail} <span className="text-muted-foreground">({f.places} place{f.places === 1 ? "" : "s"}; {f.who})</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-muted-foreground">Nothing urgent.</p>
        )}
      </Section>
      <Section title="Pages checked, and pages not checked" count={s.pages ? `${s.pages.checked} checked, ${s.pages.failed} failed, ${s.pages.notChecked} not checked` : undefined}>
        {doc.coverageNote && <p className="mb-2 text-sm text-muted-foreground">{doc.coverageNote}</p>}
        <Table head={["Page", "Status", "Result", "Why not checked"]} rows={doc.coverage.map((r) => [<a key="a" href={r.url} target="_blank" rel="noreferrer" className="underline">{r.path}</a>, <Tag key="t" v={r.status} />, r.result || "-", r.reason || "-"])} empty="The website hasn't been checked yet." />
      </Section>
      <Section title="Quote form, step by step" count={`${s.form.pass} passed, ${s.form.fail} failed, ${s.form.notChecked} not checked`}>
        <Table head={["Funnel", "Test", "Expected", "What happened", "Result"]} rows={doc.cases.map((c) => [`${c.funnel} (${c.device})`, <span key="t" title={c.steps}>{c.test}</span>, c.expected, c.actual, <Tag key="r" v={c.result} />])} empty="No test with form checks yet: run a test." />
      </Section>
      <Section title="Prices: the API against the page" count={doc.prices.length ? `${doc.prices.length} compared` : "none compared"}>
        {doc.priceSource && <p className="mb-2 text-sm text-muted-foreground">{doc.priceSource}</p>}
        {doc.firstPrices.map((f) => <p key={f.funnel} className="mb-1 text-sm"><span className="font-medium">{f.funnel}:</span> {f.text}</p>)}
        <Table head={["Funnel", "Item", "API price", "Page price", "Result", "Notes"]} rows={doc.prices.map((r) => [`${r.funnel} (${r.device})`, r.item, money(r.apiPrice), r.pageText ?? money(r.pagePrice), <Tag key="r" v={r.result} />, r.note])} empty="No product prices were shown on the steps the tests reached." />
      </Section>
      <Section title="Bugs" count={`${doc.bugs.length}${s.known ? `, ${s.known} known` : ""}`}>
        <Table head={["ID", "Severity", "Problem", "Where", "What happened", "Who"]} rows={doc.bugs.map((b) => [b.id, <span key="s" className="flex gap-1"><Tag v={b.severity} />{b.known && <Tag v="known" />}</span>, b.title, `${b.places.slice(0, 3).join("; ")}${b.places.length > 3 ? ` and ${b.places.length - 3} more` : ""}`, b.actual, b.who])} empty="No bugs found." />
      </Section>
      <Section title="Not checked, and why" count={`${doc.notChecked.length}`}>
        <Table head={["What", "Where", "Why"]} rows={doc.notChecked.map((r) => [r.what, r.where, r.reason])} empty="Everything was checked." />
      </Section>
    </section>
  );
}
