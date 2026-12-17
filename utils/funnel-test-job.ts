import { after } from "next/server";
import { createAdminClient } from "@/utils/pagespeed";
import {
  funnelTesterFetch,
  startFunnelTest,
  syncFunnelTest,
  syncUiCheck,
  TEST_TIME_LIMIT_MINUTES,
  VIEWPORTS,
} from "@/utils/funnel-tester";

// A funnel test belongs to the server, not to the browser page that started it.
//
// The page only starts a test and then polls for news. This job runs on the server
// after the "started" answer has gone back to the page, and carries the test through
// to the end even if the page is closed:
//   1. (optional) waits for the landing page check to finish and saves it
//   2. starts the quote form test on the tester
//   3. follows it until its result is saved (or it hits the time limit)
// The page's own polling and this job can both ask for news: syncFunnelTest and
// syncUiCheck make sure a finished test is saved only once.
//
// It needs the server process to keep running (the local app, or a server host):
// on a serverless host the job is cut off after its time limit, and the page or the
// next visit picks the test up again.

type Viewport = (typeof VIEWPORTS)[number];

const POLL_MS = 5000;
// The landing page check normally takes 1-3 minutes
const LANDING_CHECK_LIMIT_MS = Number(process.env.FUNNEL_LANDING_CHECK_LIMIT_MINUTES || 20) * 60_000;

// Funnels with a job in this server process, so one funnel never gets two jobs
const activeJobs: Set<string> = ((globalThis as any).__funnelTestJobs ??= new Set());

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export function runTestInBackground(
  funnel: { id: string; name: string; url: string; domain_id?: string | null },
  viewports: Viewport[],
  opts: { landingCheck: boolean; testResultsButtons: boolean }
) {
  if (activeJobs.has(funnel.id)) return;
  activeJobs.add(funnel.id);
  after(async () => {
    try {
      await runJob(funnel, viewports, opts);
    } catch (err) {
      console.error(`[funnel-test-job] ${funnel.name}:`, err);
    } finally {
      activeJobs.delete(funnel.id);
    }
  });
}

async function runJob(
  funnel: { id: string; name: string; url: string; domain_id?: string | null },
  viewports: Viewport[],
  opts: { landingCheck: boolean; testResultsButtons: boolean }
) {
  // The service key: this runs after the request, without the user's session
  const db = createAdminClient();
  const read = async () => (await db.from("funnels").select("*").eq("id", funnel.id).maybeSingle()).data;

  if (opts.landingCheck) {
    // 1. The landing page check was started by the request; wait for it and save it
    const until = Date.now() + LANDING_CHECK_LIMIT_MS;
    for (;;) {
      const row = await read();
      if (!row || row.test_status !== "running") return; // stopped by the user meanwhile
      if (row.ui_status !== "running") break;
      if (Date.now() > until) {
        // Too long: give up on the landing check, the quote form test still runs
        if (row.ui_run_id) {
          await funnelTesterFetch(`/check-ui-batch/${encodeURIComponent(row.ui_run_id)}/cancel`, { method: "POST" }).catch(() => null);
        }
        await db.from("funnels").update({ ui_status: "error", ui_results: null, ui_checked_at: new Date().toISOString() }).eq("id", funnel.id);
        break;
      }
      await syncUiCheck(db, row).catch(err => console.error(`[funnel-test-job] landing check of ${funnel.name}:`, err?.message ?? err));
      await sleep(POLL_MS);
    }

    // 2. Start the quote form test, unless it was stopped meanwhile
    const row = await read();
    if (!row || row.test_status !== "running" || row.test_run_id) return;
    try {
      await startFunnelTest(db, row, viewports, opts.testResultsButtons, true, true);
    } catch (err: any) {
      // Couldn't start (tester down, no free test number...): say so on the funnel
      await db
        .from("funnels")
        .update({ test_status: "error", test_failure: `Couldn't start the quote form test: ${err?.message ?? err}`, test_finished_at: new Date().toISOString() })
        .eq("id", funnel.id)
        .eq("test_status", "running");
      return;
    }
  }

  // 3. Follow the test until it is saved. syncFunnelTest also stops it at the time
  // limit; this loop stops a little later in any case, so it can never run forever.
  const giveUpAt = Date.now() + (TEST_TIME_LIMIT_MINUTES + 10) * 60_000;
  while (Date.now() < giveUpAt) {
    await sleep(POLL_MS);
    const row = await read();
    if (!row || row.test_status !== "running") return;
    await syncFunnelTest(db, row).catch(err => console.error(`[funnel-test-job] ${funnel.name}:`, err?.message ?? err));
  }
}
