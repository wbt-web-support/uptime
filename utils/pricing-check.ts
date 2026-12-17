import type { SupabaseClient } from "@supabase/supabase-js";
import { funnelTesterFetch, saveReport, testEntry } from "@/utils/funnel-tester";

// The pricing and conditions check (tester/src/pricing.ts), from the app's side: one
// desktop walk per path of the funnel's pricing rules file, each following that path's
// answers. Prices are compared by code only - never by the AI. The result is saved in
// funnel_reports (kind "pricing", viewport "both").

export interface PricingRow {
  name: string;
  answers: string[];
  kind: "path" | "disqualify";
  verdict: "pass" | "fail" | "suspicious" | "not tested";
  expected: string;
  actual: string;
  notes: string[];
}

export interface PricingReport {
  funnel: string;
  funnelUrl: string;
  rulesFile: string;
  startedAt: string;
  finishedAt: string;
  stopped: boolean;
  rows: PricingRow[];
  status: "pass" | "fail" | "not tested";
}

export interface PricingJob {
  id: string;
  funnelKey: string;
  status: "running" | "done" | "failed";
  messages: string[];
  startedAt: string;
  finishedAt?: string;
  reportFile?: string;
  error?: string;
  saved?: boolean;
}

// Which rules file the tester uses for this funnel (null = none yet)
export async function pricingRulesFor(url: string): Promise<{ file: string; funnel: string; paths: string[]; disqualify: string[] } | null> {
  const res = await funnelTesterFetch(`/pricing-rules?url=${encodeURIComponent(url)}`);
  if (!res.ok) throw new Error(`Funnel tester responded with status ${res.status}`);
  return res.json();
}

export async function startPricingCheck(
  supabase: SupabaseClient,
  funnel: { url: string; name: string; domain_id?: string | null }
): Promise<PricingJob> {
  const { startUrl, entryHint } = await testEntry(supabase, funnel);
  const res = await funnelTesterFetch("/pricing-check", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: funnel.url, startUrl, entryHint, name: funnel.name }),
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 409 && body.job) return body.job as PricingJob;
  if (!res.ok) throw new Error(body.error || `Funnel tester responded with status ${res.status}`);
  return body.job as PricingJob;
}

// One save at a time per funnel (the page's polling and the background job both ask)
const locks: Map<string, Promise<unknown>> = ((globalThis as any).__pricingCheckLocks ??= new Map());

/**
 * How the latest pricing check of a funnel is going. Once it has finished, its result
 * is saved (once) and the tester is told so. null = the tester has no check of this
 * funnel (none since it started).
 */
export async function syncPricingCheck(supabase: SupabaseClient, funnelId: string, url: string): Promise<PricingJob | null> {
  const previous = locks.get(funnelId) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    const res = await funnelTesterFetch(`/pricing-check/status?url=${encodeURIComponent(url)}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Funnel tester responded with status ${res.status}`);
    const { job } = (await res.json()) as { job: PricingJob };
    if (job.status === "done" && !job.saved && job.reportFile) {
      const reportRes = await funnelTesterFetch(`/reports/${encodeURIComponent(job.reportFile)}`);
      if (reportRes.ok) {
        const report = (await reportRes.json()) as PricingReport;
        await saveReport(supabase, funnelId, "pricing", "both", report.status, report);
        await funnelTesterFetch("/pricing-check/saved", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url }),
        });
        job.saved = true;
      }
    }
    return job;
  });
  locks.set(funnelId, next);
  try {
    return await next;
  } finally {
    if (locks.get(funnelId) === next) locks.delete(funnelId);
  }
}
