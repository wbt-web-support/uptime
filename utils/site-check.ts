import type { SupabaseClient } from "@supabase/supabase-js";
import { funnelTesterFetch, saveReport } from "@/utils/funnel-tester";

// The whole-website design check (tester/src/siteCheck.ts), from the app's side:
// start it on the tester, follow it, and save its result in funnel_reports
// (kind "site_ui", viewport "both", under the website's landing funnel).
// It never fills in or submits anything, and its notes never fail a test.

export interface SiteCheckJob {
  id: string;
  site: string;
  status: "running" | "done" | "failed";
  messages: string[];
  startedAt: string;
  finishedAt?: string;
  reportFile?: string;
  error?: string;
  saved?: boolean;
}

export const siteOf = (url: string) => new URL(url).hostname.toLowerCase().replace(/^www\./, "");

export async function startSiteCheck(url: string, maxPages?: number): Promise<SiteCheckJob> {
  const res = await funnelTesterFetch("/check-site", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url, maxPages }),
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 409 && body.job) return body.job as SiteCheckJob;
  if (!res.ok) throw new Error(body.error || `Funnel tester responded with status ${res.status}`);
  return body.job as SiteCheckJob;
}

// One save at a time per website (the page's polling and the background job both ask)
const locks: Map<string, Promise<unknown>> = ((globalThis as any).__siteCheckLocks ??= new Map());

/**
 * How the latest check of a website is going. Once it has finished, its result is
 * saved (once) and the tester is told so. null = the tester has no check of this
 * website (none since it started).
 */
export async function syncSiteCheck(supabase: SupabaseClient, funnelId: string, site: string): Promise<SiteCheckJob | null> {
  const previous = locks.get(site) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    const res = await funnelTesterFetch(`/check-site/status?site=${encodeURIComponent(site)}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Funnel tester responded with status ${res.status}`);
    const { job } = (await res.json()) as { job: SiteCheckJob };
    if (job.status === "done" && !job.saved && job.reportFile) {
      const reportRes = await funnelTesterFetch(`/reports/${encodeURIComponent(job.reportFile)}`);
      if (reportRes.ok) {
        const report = await reportRes.json();
        const notes = Array.isArray(report?.problems) ? report.problems.length : 0;
        await saveReport(supabase, funnelId, "site_ui", "both", notes > 0 ? "issues" : "ok", report);
        await funnelTesterFetch("/check-site/saved", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ site }),
        });
        job.saved = true;
      }
    }
    return job;
  });
  locks.set(site, next);
  try {
    return await next;
  } finally {
    if (locks.get(site) === next) locks.delete(site);
  }
}
