import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/utils/supabase/server";
import { sendFunnelAlert } from "@/utils/notifications";
import { buildSummary, deriveStages, digestRun, stoppedBySafeMode, type RunDigest, uncountedButton, explainFailure, quoteFormEmailNote, resultsButtonNote, resultsButtonWorked, summarizeWalk, type FinalActionLike, type ResultsButton, type WalkReport } from "@/utils/funnel-report";

// The funnel tester (tester/ in this project) runs as its own always-on process:
// a walk drives a real browser for minutes, which does not fit a serverless function.
export const FUNNEL_TESTER_URL = (process.env.FUNNEL_TESTER_URL || "http://localhost:4000").replace(/\/$/, "");
// On Vercel, "localhost" is Vercel's own server, not the computer running the tester:
// without FUNNEL_TESTER_URL the live site has no tester, and tests run from the local app
const TESTER_CONNECTED = !!process.env.FUNNEL_TESTER_URL || !process.env.VERCEL;
// Must match FUNNEL_TESTER_API_KEY on the backend once it is set there
const FUNNEL_TESTER_API_KEY = process.env.FUNNEL_TESTER_API_KEY;
// Minimum gap before the same funnel can be tested again after a finished test
// A day: Twilio blocks test numbers that are sent codes again and again
const RETEST_COOLDOWN_MINUTES = Number(process.env.FUNNEL_RETEST_COOLDOWN_MINUTES || 24 * 60);
// A test still on "Testing..." after this long is stopped and marked as timed out.
// Generous: a two-device test can wait several times for a test number to be free.
export const TEST_TIME_LIMIT_MINUTES = Number(process.env.FUNNEL_TEST_TIME_LIMIT_MINUTES || 60);
/** How a timed-out test's failure starts (the dashboard explains it) */
export const TIMED_OUT = "Timed out";

// One save at a time per funnel. Both the page (polling) and the background job (see
// funnel-test-job.ts) ask whether a test has finished; without this, both could save
// the same finished test twice (two reports, two history rows, two alert emails).
// Kept on globalThis so Next's hot reload doesn't make a second map.
const syncLocks: Map<string, Promise<unknown>> = ((globalThis as any).__funnelSyncLocks ??= new Map());
async function withSyncLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = syncLocks.get(key) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(fn);
  syncLocks.set(key, next);
  try {
    return await next;
  } finally {
    if (syncLocks.get(key) === next) syncLocks.delete(key);
  }
}

// The funnel as it is in the database right now (another poll may have just saved it)
async function freshFunnel(supabase: SupabaseClient, funnel: any): Promise<any> {
  const { data } = await supabase.from("funnels").select("*").eq("id", funnel.id).maybeSingle();
  return data ?? funnel;
}

// Same rule as the /api/check routes: signed in and listed in ADMIN_EMAIL.
// Returns the Supabase client, or the error response to send back.
export async function requireAdmin() {
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession();

  if (!session) {
    return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }

  const adminEmail = process.env.ADMIN_EMAIL || "admin@example.com";
  const adminEmails = adminEmail.split(',').map(email => email.trim().toLowerCase());

  if (!session.user?.email || !adminEmails.includes(session.user.email.toLowerCase())) {
    return { error: NextResponse.json({ error: "Admin access required" }, { status: 403 }) };
  }

  return { supabase };
}

// In the order they are tested
export const VIEWPORTS = ["mobile", "desktop"] as const;
type Viewport = (typeof VIEWPORTS)[number];

const deviceLabel = (v: Viewport) => (v === "desktop" ? "Desktop" : "Mobile");

// How many full reports to keep per funnel, kind and device: the latest test and
// the one before it. Saving a 3rd deletes the oldest, so the database stays small.
const REPORTS_KEPT = 2;

// Copy a finished report into the database (the tester's own files can be wiped by
// a redeploy) and drop the oldest beyond REPORTS_KEPT. Returns the new row's id.
// kind "site_ui" = the whole-website design check, "pricing" = the pricing check;
// those use viewport "both" (one report covers mobile and desktop)
export async function saveReport(
  supabase: SupabaseClient,
  funnelId: string,
  kind: "test" | "ui" | "site_ui" | "pricing",
  viewport: Viewport | "both",
  status: string,
  report: unknown
): Promise<string | null> {
  // A funnel walk report is tens of KB (every step, log and API call). Keep a small
  // summary inside it so the Issues page can read just that via report->_summary.
  const withSummary =
    kind === "test" && report && typeof report === "object"
      ? { ...(report as object), _summary: summarizeWalk(report as WalkReport) }
      : report;
  // Postgres JSONB rejects the NUL character ("unsupported Unicode escape
  // sequence"). Sites' API responses copied into the report sometimes contain one,
  // which silently lost that device's whole report - drop them before saving.
  const stored = JSON.parse(JSON.stringify(withSummary).replace(/\\u0000/g, ""));

  // One retry: a dropped connection ("fetch failed") lost reports too
  let saved: { id: string } | null = null;
  for (let attempt = 1; attempt <= 2 && !saved; attempt++) {
    const { data, error } = await supabase
      .from("funnel_reports")
      .insert({ funnel_id: funnelId, kind, viewport, status, report: stored })
      .select("id")
      .single();
    if (data) saved = data;
    else if (attempt === 2 || !/fetch failed|network|timeout/i.test(error?.message ?? "")) {
      console.error("[funnel-tester] could not save report:", error?.message);
      return null;
    }
  }
  if (!saved) return null;

  const { data: older } = await supabase
    .from("funnel_reports")
    .select("id")
    .eq("funnel_id", funnelId)
    .eq("kind", kind)
    .eq("viewport", viewport)
    .order("created_at", { ascending: false })
    .range(REPORTS_KEPT, REPORTS_KEPT + 100);
  if (older?.length) {
    await supabase.from("funnel_reports").delete().in("id", older.map(r => r.id));
  }

  return saved.id;
}

// ---------------------------------------------------------------------------
// Funnel test: AI walk through the funnel on desktop then mobile
// ---------------------------------------------------------------------------

export interface QaIssueDigest {
  code: string;
  severity: string;
  what: string;
  subject: string;
  step: number | null;
}

interface ViewportResult {
  status: "passed" | "failed" | "error";
  failure: string | null;
  // The site's own request failing (e.g. its postcode lookup answering 403), which
  // is usually the real reason behind a "blocked" walk
  site_problem?: string | null;
  steps: number | null;
  tracking_ok: boolean | null;
  report_id: string | null;
  // Results-page buttons (Save quote, Checkout...) when they were tested: how many
  // worked, which didn't, and whether a (test) card payment went through
  // (list: every button with what happened - from tests run after it was added)
  results_buttons?: { ok: number; total: number; failed: string[]; payment: string; payment_note?: string | null; list?: ResultsButton[] } | null;
  // The walk reached an SMS-code screen - for the "SMS verified" stage
  otp_seen?: boolean;
  // Whether submitting the quote form sent an email, from the site's own reply
  email_note?: string | null;
  // Google Tag Manager was found on the quote form (on at least one step - a single
  // step can miss it while the page is busy); false = the site has no GTM
  gtm_found?: boolean | null;
  // Outcome, reason, screenshot, trace... for the "Results by device" table
  run?: RunDigest | null;
  // Prices read during the walk, checked by code against the funnel's pricing rules
  // (tester/pricing-rules) and by plain sanity checks. "fail" only from a rule.
  pricing?: {
    status: string;
    rulesFile: string | null;
    path: string | null;
    notes: string[];
    finalPriceText: string | null;
    answers?: string[];
    /** Item | API price | page price | expected | result (tester/src/pricing.ts) */
    rows?: PriceRowLite[];
    /** Where the first price showed, and whether that is before the contact details */
    firstPrice?: { step: number | null; text: string | null; contactStep: number | null; beforeContact: boolean | null } | null;
    apiOnly?: number;
    priceSource?: string | null;
  } | null;
  // Quote form test cases, PASS / FAIL / NOT CHECKED (tester/src/formCases.ts)
  form_cases?: FormCaseLite[] | null;
  // The QA report's Critical and Warning issues (not the run's own failure, shown above),
  // as codes from tester/src/issueCatalog.ts - for the issue lists and the summary page
  qa_issues?: QaIssueDigest[] | null;
}

// Accepts "desktop", "mobile" or both, as the funnel tester's own dashboard offers
export function parseViewports(raw: unknown): Viewport[] {
  if (!Array.isArray(raw) || raw.length === 0) return [...VIEWPORTS];
  const picked = VIEWPORTS.filter(v => raw.includes(v));
  return picked.length ? picked : [...VIEWPORTS];
}

// Kick off a walk (mobile first, then desktop) and mark the funnel as running.
// With WBT_ALLOW_LIVE_SUBMIT=true on the tester, each device submits the funnel's form
// for real, so each one creates a real lead; otherwise it stops just before that.
// Every test starts on the client's homepage, as a real visitor would. For a funnel
// page such as /ashp-quote/ the walker is told to enter the site through the link to
// that page, so each service's funnel (boiler, heat pump, air con, solar...) is reached
// via its own button rather than whichever the walker would pick first.
export async function testEntry(supabase: SupabaseClient, funnel: { url: string; domain_id?: string | null }) {
  const target = new URL(funnel.url);
  if (target.pathname.replace(/\/+$/, "") === "") return { startUrl: funnel.url, entryHint: undefined };

  let homepage = `${target.origin}/`;
  if (funnel.domain_id) {
    const { data: domain } = await supabase.from("domains").select("uptime_url").eq("id", funnel.domain_id).maybeSingle();
    // Only use the client's listed homepage if it's the same site as the funnel
    try {
      if (domain?.uptime_url && new URL(domain.uptime_url).hostname.replace(/^www\./, "") === target.hostname.replace(/^www\./, "")) {
        homepage = domain.uptime_url;
      }
    } catch {
      // keep the funnel's own origin
    }
  }
  return { startUrl: homepage, entryHint: funnel.url };
}

const hoursOrMinutes = (min: number) =>
  min < 60 ? `${min} minute${min === 1 ? "" : "s"}` : `${Math.round(min / 60)} hour${Math.round(min / 60) === 1 ? "" : "s"}`;

export async function startFunnelTest(
  supabase: SupabaseClient,
  funnel: { id: string; name: string; url: string; domain_id?: string | null },
  viewports: Viewport[] = [...VIEWPORTS],
  // After a successful submit, also click whichever results-page buttons the site
  // has (Save quote, Book installation, Checkout...) and complete their follow-up
  // forms. A results page without any is simply skipped. False stops at the submit.
  testResultsButtons = true,
  // A person pressing Run test on this one funnel and confirming "test again anyway"
  // skips the cool-down below; automatic and bulk tests never do
  ignoreCooldown = false,
  // true = this test was already claimed (marked running) by claimFunnelTest, while
  // the landing page check ran first
  claimed = false
) {
  // Never two tests of one funnel at once, whoever starts them (page, auto-test,
  // script) - each one submits the form, so overlapping runs mean duplicate leads
  if (!claimed) await checkCanStart(supabase, funnel.id, ignoreCooldown);

  const { startUrl, entryHint } = await testEntry(supabase, funnel);
  const res = await funnelTesterFetch("/run-batch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      items: [{ url: startUrl, name: funnel.name, entryHint }],
      viewports,
      testFinalActions: testResultsButtons,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.batchId) {
    throw new Error(data.error || `Funnel tester responded with status ${res.status}`);
  }

  // A claimed test keeps its start time, so the time limit counts the landing check too
  const startedAt = claimed ? ((await freshFunnel(supabase, funnel)).test_started_at ?? new Date().toISOString()) : new Date().toISOString();
  const { error } = await supabase
    .from("funnels")
    .update({
      test_status: "running",
      test_run_id: data.batchId,
      test_failure: null,
      test_steps: null,
      test_tracking_ok: null,
      test_report_file: null,
      test_results: null,
      test_started_at: startedAt,
      test_finished_at: null,
    })
    .eq("id", funnel.id);
  if (error) throw error;

  return { runId: data.batchId as string, startedAt };
}

// Is a new test allowed now? Throws a readable reason when not:
//  - a test is already running for this funnel
//  - the cool-down after a finished test: re-testing the same funnel over and over asks
//    its site for SMS codes again and again, which gets test numbers blocked. A test
//    that was stopped or crashed (status "error") can be re-run straight away.
export async function checkCanStart(supabase: SupabaseClient, funnelId: string, ignoreCooldown: boolean) {
  const { data: current } = await supabase
    .from("funnels")
    .select("test_status, test_finished_at")
    .eq("id", funnelId)
    .maybeSingle();
  if (current?.test_status === "running") {
    throw new Error("A test is already running for this funnel");
  }
  if (!ignoreCooldown && (current?.test_status === "passed" || current?.test_status === "failed") && current.test_finished_at) {
    const readyAt = new Date(current.test_finished_at).getTime() + RETEST_COOLDOWN_MINUTES * 60_000;
    if (Date.now() < readyAt) {
      const mins = Math.ceil((readyAt - Date.now()) / 60_000);
      throw new Error(
        `This funnel was tested less than ${hoursOrMinutes(RETEST_COOLDOWN_MINUTES)} ago. To protect the test phone numbers from being blocked, it can be tested again in ${hoursOrMinutes(mins)}.`
      );
    }
  }
}

// Marks a test as started before its walk begins (the landing page check runs first),
// so the page shows "Running..." and the test belongs to the server from now on.
// Returns false when another test got there first.
export async function claimFunnelTest(supabase: SupabaseClient, funnelId: string): Promise<{ startedAt: string } | null> {
  const startedAt = new Date().toISOString();
  const claim = {
    test_status: "running",
    test_run_id: null,
    test_failure: null,
    test_steps: null,
    test_tracking_ok: null,
    test_report_file: null,
    test_results: null,
    test_started_at: startedAt,
    test_finished_at: null,
  };
  // Two separate claims, each only succeeding when no test is running:
  //  1. a funnel never tested has no status (NULL); "not running" never matches NULL in
  //     the database, so without this a new funnel could never start
  //  2. a funnel tested before, whose status isn't "running"
  const fresh = await supabase.from("funnels").update(claim).eq("id", funnelId).is("test_status", null).select("id");
  if (fresh.error) throw fresh.error;
  if (fresh.data && fresh.data.length > 0) return { startedAt };
  const { data, error } = await supabase.from("funnels").update(claim).eq("id", funnelId).neq("test_status", "running").select("id");
  if (error) throw error;
  return data && data.length > 0 ? { startedAt } : null;
}

// A test still running after TEST_TIME_LIMIT_MINUTES: stop it on the tester and mark it
// as timed out, with the reason. Returns the saved funnel, or null when it isn't stuck.
// Nothing is decided when the tester can't be reached (it may be running on another
// computer): that test is left alone.
async function timeOutIfStuck(supabase: SupabaseClient, funnel: any): Promise<any | null> {
  const started = funnel.test_started_at ? new Date(funnel.test_started_at).getTime() : NaN;
  if (!Number.isFinite(started) || Date.now() - started < TEST_TIME_LIMIT_MINUTES * 60_000) return null;
  try {
    if (funnel.test_run_id) await funnelTesterFetch(`/batch/${encodeURIComponent(funnel.test_run_id)}/cancel`, { method: "POST" });
    if (funnel.ui_status === "running" && funnel.ui_run_id) {
      await funnelTesterFetch(`/check-ui-batch/${encodeURIComponent(funnel.ui_run_id)}/cancel`, { method: "POST" });
    }
  } catch (err: any) {
    if (err?.code === "TESTER_OFFLINE") return null;
  }
  const where = funnel.test_run_id ? "during the quote form test" : "during the landing page check, before the quote form test started";
  const update: Record<string, unknown> = {
    test_status: "error",
    test_failure: `${TIMED_OUT}: the test was still on "Testing..." after ${TEST_TIME_LIMIT_MINUTES} minutes (${where}), so it was stopped. Usually the site stopped answering, or the test waited too long for a free test phone number. Run it again; if it happens again, open the step-by-step report.`,
    test_finished_at: new Date().toISOString(),
  };
  if (funnel.ui_status === "running") Object.assign(update, { ui_status: "error", ui_results: null, ui_checked_at: new Date().toISOString() });
  const { data: updated, error } = await supabase.from("funnels").update(update).eq("id", funnel.id).eq("test_status", "running").select().maybeSingle();
  if (error) throw error;
  return updated ?? (await freshFunnel(supabase, funnel));
}

// Turn one finished device run into its result, saving the full report to the database
async function readViewportResult(
  supabase: SupabaseClient,
  funnelId: string,
  viewport: Viewport,
  run: any
): Promise<ViewportResult> {
  if (!run || run.status === "failed") {
    return { status: "error", failure: run?.error || "Test crashed", steps: null, tracking_ok: null, report_id: null };
  }

  const result: ViewportResult = {
    status: run.completed ? "passed" : "failed",
    failure: null,
    steps: null,
    tracking_ok: null,
    report_id: null,
  };

  if (run.reportFile) {
    const reportRes = await funnelTesterFetch(`/reports/${encodeURIComponent(run.reportFile)}`);
    if (reportRes.ok) {
      const [report] = await reportRes.json();
      if (report) {
        result.failure = report.failure || null;
        result.run = digestRun(report);
        // Ended on purpose: not a fault of the funnel, so no "broken" email either
        if (stoppedBySafeMode(report.failure)) result.status = "error";
        result.site_problem = summarizeWalk(report).siteProblem ?? null;
        // Only the buttons on the results page itself count - not the steps inside
        // them (e.g. "Add" / "Next" within checkout)
        // Payment links ("Make A Payment" to a live Stripe page - a test never pays)
        // and phone / email links don't count either way
        const buttons: FinalActionLike[] = (Array.isArray(report.finalActions) ? report.finalActions : []).filter(
          (b: FinalActionLike) => !uncountedButton(b)
        );
        const paymentItem = buildSummary(report).find(s => s.title === "Checkout payment");
        const payment = paymentItem?.value ?? "No checkout";
        const worked = (b: FinalActionLike) => resultsButtonWorked(b, payment);
        if (buttons.length === 0 && result.status === "passed") {
          // Results page had none of these buttons - nothing to test, not a failure
          result.results_buttons = { ok: 0, total: 0, failed: [], payment: "No checkout" };
        } else if (buttons.length > 0) {
          result.results_buttons = {
            ok: buttons.filter(worked).length,
            total: buttons.length,
            failed: buttons.filter(b => !worked(b)).map(b => b.label).slice(0, 6),
            payment,
            // e.g. "Stripe is live - a test can't pay there..." (only when there's a checkout)
            payment_note: payment !== "No checkout" ? paymentItem?.note ?? null : null,
            list: buttons.slice(0, 30).map(b => ({ label: b.label, ok: worked(b), note: resultsButtonNote(b, worked(b)) })),
          };
        }
        result.steps = Array.isArray(report.steps) ? report.steps.length : null;
        if (Array.isArray(report.qa?.issues)) {
          result.qa_issues = report.qa.issues
            .filter((i: any) => i && i.code && i.severity !== "Info" && !i.fromRunFailure)
            .slice(0, 20)
            .map((i: any) => ({ code: String(i.code), severity: String(i.severity), what: String(i.what ?? "").slice(0, 300), subject: String(i.subject ?? ""), step: i.step ?? null }));
        }
        if (report.pricing) {
          const p = report.pricing;
          result.pricing = {
            status: String(p.status ?? "not tested"),
            rulesFile: p.rulesFile ?? null,
            // The rule path this run followed (its name), if any
            path: typeof p.path === "string" ? p.path : p.path?.name ?? null,
            // Fail notes from the rule first, then the "Suspicious" sanity notes
            notes: (Array.isArray(p.notes) ? p.notes : [])
              .map((n: any) => (typeof n === "string" ? n : String(n?.text ?? "")))
              .filter(Boolean)
              .slice(0, 8),
            finalPriceText: p.finalPriceText ?? null,
            answers: Array.isArray(p.answers) ? p.answers.slice(0, 30).map(String) : [],
            // Problems first, so a long product list never hides one
            rows: (Array.isArray(p.rows) ? p.rows : [])
              .sort((a: any, b: any) => (a.result === "PASS" ? 1 : 0) - (b.result === "PASS" ? 1 : 0))
              .slice(0, 60)
              .map((r: any) => ({ ...r, item: cut(r.item, 120), note: cut(r.note, 240) })),
            firstPrice: p.firstPrice ?? null,
            apiOnly: typeof p.apiOnly === "number" ? p.apiOnly : 0,
            priceSource: p.priceSource ?? null,
          };
          // A displayed price that breaks the funnel's rules fails the test (never the
          // sanity notes: those are only "Suspicious")
          if (p.status === "fail" && result.status === "passed") {
            result.status = "failed";
            result.failure = `Pricing: ${result.pricing.notes[0] ?? "the price shown doesn't match the pricing rules"}`;
          }
        }
        if (Array.isArray(report.formCases)) {
          result.form_cases = report.formCases.slice(0, 30).map((c: any) => ({
            test: cut(c.test, 120),
            steps: cut(c.steps, 300),
            expected: cut(c.expected, 300),
            actual: cut(c.actual, 400),
            result: c.result === "PASS" || c.result === "FAIL" ? c.result : "NOT CHECKED",
            ...(c.code ? { code: String(c.code) } : {}),
          }));
        }
        // An "_otp" screenshot is taken on every SMS-code screen the walk handled
        result.email_note = quoteFormEmailNote(report);
        result.otp_seen = Array.isArray(report.steps) && report.steps.some((s: any) => /_otp\.png$/.test(s?.screenshot ?? ""));
        result.tracking_ok = !!(report.gtmPresentThroughout || report.gtagPresentThroughout);
        result.gtm_found = Array.isArray(report.steps) && report.steps.length > 0
          ? report.steps.some((s: any) => s?.tracking?.gtmPresent === true)
          : null;
        result.report_id = await saveReport(supabase, funnelId, "test", viewport, result.status, report);
      }
    }
  }
  return result;
}

/** One quote form test case, as saved with the test */
export interface FormCaseLite {
  test: string;
  steps: string;
  expected: string;
  actual: string;
  result: "PASS" | "FAIL" | "NOT CHECKED";
  code?: string;
}

/** One price row: the API price, the price on the page, and the verdict */
export interface PriceRowLite {
  item: string;
  source: "api" | "rules";
  apiPrice: number | null;
  pagePrice: number | null;
  pageText: string | null;
  expected: number | null;
  step: number | null;
  result: "PASS" | "FAIL" | "SUSPICIOUS" | "NOT CHECKED";
  note: string;
}

const cut = (v: unknown, n: number) => String(v ?? "").slice(0, n);

// What the page shows for each device while a walk runs
export interface LiveRun {
  status: "queued" | "running" | "completed" | "failed";
  messages: string[];
  latestScreenshot?: string;
  // Paused until a test phone number can be sent a code again
  waitingForOtpCapacity?: boolean;
}

// Ask the backend how a running test is going. While it runs, returns each device's
// live log and newest screenshot; once every device has finished, saves the outcome
// (only once, whoever asks: the page or the background job). A test running for longer
// than TEST_TIME_LIMIT_MINUTES is stopped and marked as timed out.
export async function syncFunnelTest(
  supabase: SupabaseClient,
  funnel: any
): Promise<{ funnel: any; message?: string; screenshot?: string; live?: Partial<Record<Viewport, LiveRun>> }> {
  if (funnel.test_status !== "running") return { funnel };
  return withSyncLock(`test:${funnel.id}`, async () => {
    const row = await freshFunnel(supabase, funnel);
    if (row.test_status !== "running") return { funnel: row };
    const timedOut = await timeOutIfStuck(supabase, row);
    if (timedOut) return { funnel: timedOut };
    // Claimed, and the landing page check is still running first
    if (!row.test_run_id) return { funnel: row, message: "Checking the landing page's quote buttons first..." };
    return syncFunnelTestNow(supabase, row);
  });
}

async function syncFunnelTestNow(
  supabase: SupabaseClient,
  funnel: any
): Promise<{ funnel: any; message?: string; screenshot?: string; live?: Partial<Record<Viewport, LiveRun>> }> {
  if (funnel.test_status !== "running" || !funnel.test_run_id) {
    return { funnel };
  }

  const statusRes = await funnelTesterFetch(`/batch/${encodeURIComponent(funnel.test_run_id)}/status`);

  let update: Record<string, unknown>;

  if (statusRes.status === 404) {
    // Batch status lives in the backend's memory, so a restart loses it
    // Batch status lives in the backend's memory, so a restart loses it. The results
    // stored on the funnel are from an older test: not shown as this one's
    update = { test_status: "error", test_failure: "Test was interrupted (the funnel tester restarted)", test_results: null };
  } else if (!statusRes.ok) {
    throw new Error(`Funnel tester responded with status ${statusRes.status}`);
  } else {
    const batch = await statusRes.json();
    const runs = batch.items?.[0]?.runs ?? {};
    // Only the devices chosen for this test have a run
    const tested = VIEWPORTS.filter(v => runs[v]);

    const active = tested.find(v => runs[v]?.status === "running") ?? tested.find(v => runs[v]?.status === "queued");
    if (active && !batch.done) {
      const live: Partial<Record<Viewport, LiveRun>> = {};
      for (const v of tested) {
        live[v] = {
          status: runs[v].status,
          // The log grows by a few lines a second; the page only needs the recent part
          messages: (runs[v].messages || []).slice(-200),
          latestScreenshot: runs[v].latestScreenshot,
          waitingForOtpCapacity: !!runs[v].waitingForOtpCapacity,
        };
      }
      const messages: string[] = runs[active]?.messages || [];
      return {
        funnel,
        message: `${deviceLabel(active)}: ${messages[messages.length - 1] || "Starting..."}`,
        screenshot: runs[active]?.latestScreenshot,
        live,
      };
    }

    const results: Partial<Record<Viewport, ViewportResult>> = {};
    for (const v of tested) results[v] = await readViewportResult(supabase, funnel.id, v, runs[v]);
    const all = tested.map(v => results[v]!);
    if (all.length === 0) all.push({ status: "error", failure: "No device was tested", steps: null, tracking_ok: null, report_id: null });

    // Overall result: passed only when both devices passed. A missing Google Tag
    // Manager doesn't change it - it's shown in the website report only
    const overall = all.some(r => r.status === "failed") ? "failed" : all.some(r => r.status === "error") ? "error" : "passed";
    const failures = tested
      .filter(v => results[v]!.failure)
      .map(v => `${deviceLabel(v)}: ${results[v]!.failure}`);

    update = {
      test_status: overall,
      test_results: results,
      test_failure: failures.length ? failures.join(" | ") : null,
      test_steps: all[0].steps,
      // Missing on either device counts as missing
      test_tracking_ok: all.some(r => r.tracking_ok === false) ? false : all.some(r => r.tracking_ok === true) ? true : null,
    };
  }

  update.test_finished_at = new Date().toISOString();
  const { data: updated, error } = await supabase
    .from("funnels")
    .update(update)
    .eq("id", funnel.id)
    .select()
    .single();
  if (error) throw error;

  if (update.test_results) await saveHistory(supabase, updated).catch(err => console.error("[funnel-tester] could not save history:", err));
  return { funnel: updated };
}

// ---------------------------------------------------------------------------
// Test history: one small row per finished test (kind "history", ~1 KB), kept for
// the last HISTORY_KEPT tests - full reports are too big to keep more than 2 of,
// but this is enough to see when a funnel broke and how often it fails
// ---------------------------------------------------------------------------
const HISTORY_KEPT = 30;

export interface HistoryEntry {
  started_at: string | null;
  finished_at: string;
  // working = every stage on every device passed and GTM was found
  result: "working" | "not_working" | "error";
  // Why it didn't work, in a few words (first device that failed)
  reason: string | null;
  devices: Partial<Record<Viewport, { stages: Record<string, string>; buttons: string | null; gtm: boolean | null }>>;
}

async function saveHistory(supabase: SupabaseClient, funnel: any) {
  const results: Partial<Record<Viewport, ViewportResult>> = funnel.test_results ?? {};
  // A test is saved once, even if two polls finish it at the same moment
  const { data: existing } = await supabase
    .from("funnel_reports")
    .select("id")
    .eq("funnel_id", funnel.id)
    .eq("kind", "history")
    .eq("report->>started_at", funnel.test_started_at ?? "")
    .limit(1);
  if (existing?.length) return;

  const devices: HistoryEntry["devices"] = {};
  let reason: string | null = null;
  let anyFailed = false;
  for (const v of VIEWPORTS) {
    const r = results[v];
    if (!r) continue;
    const stages = deriveStages(r);
    // (A missing Google Tag Manager is report-only - it doesn't make a test fail)
    const failed = r.status !== "passed" || Object.values(stages).includes("failed");
    if (failed && !reason) {
      const b = r.results_buttons;
      reason =
        r.status !== "passed"
          ? explainFailure(r.failure, r.site_problem)?.title ?? r.failure ?? "Failed"
          : b && b.ok < b.total
            ? `Thank-you page button not working: ${b.failed.join(", ")}`
            : "A stage failed";
      reason = `${deviceLabel(v)}: ${reason}`;
    }
    anyFailed ||= failed;
    devices[v] = {
      stages: { form: stages.form, otp: stages.otp, results: stages.results },
      buttons: r.results_buttons ? `${r.results_buttons.ok}/${r.results_buttons.total}` : null,
      gtm: r.gtm_found ?? null,
    };
  }
  const entry: HistoryEntry = {
    started_at: funnel.test_started_at ?? null,
    finished_at: funnel.test_finished_at,
    result: funnel.test_status === "error" ? "error" : anyFailed ? "not_working" : "working",
    reason,
    devices,
  };
  // The previous finished test (stopped / crashed ones don't count) - to tell
  // whether this one broke or fixed the funnel
  const { data: previousRows } = await supabase
    .from("funnel_reports")
    .select("report")
    .eq("funnel_id", funnel.id)
    .eq("kind", "history")
    .neq("status", "error")
    .order("created_at", { ascending: false })
    .limit(1);
  const previous = (previousRows?.[0]?.report as HistoryEntry | undefined) ?? null;

  await supabase
    .from("funnel_reports")
    .insert({ funnel_id: funnel.id, kind: "history", viewport: "both", status: entry.result, report: entry });

  // Email the team when a funnel breaks (it worked last time, or it's the first
  // test) and when it works again - not again for every test while it stays broken
  const alert =
    entry.result === "not_working" && (!previous || previous.result === "working")
      ? "broken"
      : entry.result === "working" && previous?.result === "not_working"
        ? "fixed"
        : null;
  if (alert) {
    const base = (process.env.NEXT_PUBLIC_SITE_URL || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "http://localhost:3000")).replace(/\/$/, "");
    await sendFunnelAlert({
      kind: alert,
      funnelName: funnel.name,
      funnelUrl: funnel.url,
      reason: entry.reason,
      reportUrl: `${base}/funnel-test/site/${new URL(funnel.url).hostname.replace(/^www\./, "")}`,
    });
  }

  const { data: older } = await supabase
    .from("funnel_reports")
    .select("id")
    .eq("funnel_id", funnel.id)
    .eq("kind", "history")
    .order("created_at", { ascending: false })
    .range(HISTORY_KEPT, HISTORY_KEPT + 100);
  if (older?.length) await supabase.from("funnel_reports").delete().in("id", older.map(r => r.id));
}

// Ask the backend to stop a running test and its UI check, then mark them stopped.
// Whatever the walker already submitted stays submitted.
export async function stopFunnelTest(supabase: SupabaseClient, funnel: any) {
  const runs: [string | null, string][] = [];
  if (funnel.test_status === "running" && funnel.test_run_id) runs.push([funnel.test_run_id, "/batch"]);
  if (funnel.ui_status === "running" && funnel.ui_run_id) runs.push([funnel.ui_run_id, "/check-ui-batch"]);

  for (const [runId, base] of runs) {
    const res = await funnelTesterFetch(`${base}/${encodeURIComponent(runId!)}/cancel`, { method: "POST" });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      // The backend's own "Unknown batchId": the run already finished or the tester
      // restarted, so there's nothing left to stop. Any other 404 means a backend
      // without the cancel endpoint - the run would carry on, so don't pretend.
      if (!(res.status === 404 && body.includes("Unknown batchId"))) {
        throw new Error(`Funnel tester could not stop the run (status ${res.status}) - is the backend up to date?`);
      }
    }
  }

  const stoppedAt = new Date().toISOString();
  const update: Record<string, unknown> = {};
  if (funnel.test_status === "running") {
    Object.assign(update, { test_status: "error", test_failure: "Stopped by user", test_finished_at: stoppedAt });
  }
  if (funnel.ui_status === "running") {
    Object.assign(update, { ui_status: "error", ui_results: null, ui_checked_at: stoppedAt });
  }
  if (Object.keys(update).length === 0) return funnel;

  const { data: updated, error } = await supabase
    .from("funnels")
    .update(update)
    .eq("id", funnel.id)
    .select()
    .single();
  if (error) throw error;
  return updated;
}

// ---------------------------------------------------------------------------
// UI check: load the page, click every quote button, look for visual problems.
// Submits no forms, so it creates no leads.
// ---------------------------------------------------------------------------

interface UiViewportResult {
  status: "ok" | "issues" | "error";
  ui_issues: string[];
  quote_buttons_found: number;
  quote_buttons_working: number;
  // Each quote button that was clicked and what it did, for the website report
  quote_buttons?: { label: string; position: string | null; works: boolean; outcome: string; picture?: string | null; box?: { x: number; y: number; w: number; h: number } | null }[];
  // The main call-to-action, only checked when the page has no quote buttons
  cta: { label: string; works: boolean } | null;
  // UK spelling / grammar mistakes in the page text; checked on desktop only
  grammar_issues?: GrammarIssue[] | null;
  // The page whose quote buttons were checked: the homepage, or - when it has none -
  // the funnel's service page (e.g. /battery-storage/)
  landing_url?: string | null;
  // A service page checked as well, when none of the homepage's buttons led to the funnel
  also_checked_url?: string | null;
  error: string | null;
  report_id: string | null;
}

// One UK English mistake found on a page
export interface GrammarIssue {
  found: string;
  suggestion: string;
  reason: string;
  // Marked on the website report once corrected on the site; a later check that
  // still finds the mistake brings it back as "to fix"
  status?: "fix" | "fixed";
}

// The UI check looks at the site's homepage, where visitors meet the quote buttons.
// Run on a quote page itself, its "Get a Quote" button only scrolls to the form
// already there, which the check misread as "does nothing".
export async function startUiCheck(
  supabase: SupabaseClient,
  funnel: { id: string; name: string; url: string; domain_id?: string | null }
) {
  // entryHint: the funnel, so its service page is checked when the homepage has no quote buttons
  const { startUrl, entryHint } = await testEntry(supabase, funnel);
  const res = await funnelTesterFetch("/check-ui-batch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items: [{ url: startUrl, name: funnel.name, entryHint }] }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.batchId) {
    throw new Error(data.error || `Funnel tester responded with status ${res.status}`);
  }

  const startedAt = new Date().toISOString();
  const { error } = await supabase
    .from("funnels")
    .update({ ui_status: "running", ui_run_id: data.batchId, ui_results: null, ui_started_at: startedAt })
    .eq("id", funnel.id);
  if (error) throw error;

  return { runId: data.batchId as string, startedAt };
}

async function readUiResult(
  supabase: SupabaseClient,
  funnelId: string,
  viewport: Viewport,
  run: any
): Promise<UiViewportResult> {
  if (!run || run.status !== "completed") {
    return {
      status: "error",
      ui_issues: [],
      quote_buttons_found: 0,
      quote_buttons_working: 0,
      cta: null,
      error: run?.error || "Check did not finish",
      report_id: null,
    };
  }

  const quoteButtons: any[] = run.quoteButtons || [];
  const uiIssues: string[] = run.uiIssues || [];
  const cta = run.ctaCheck ? { label: run.ctaCheck.label, works: !!run.ctaCheck.changed } : null;
  const working = quoteButtons.filter(b => b.works).length;
  // Design remarks ("button blends into the background") are opinions, not errors -
  // only quote buttons that don't work count as problems
  const problems = (quoteButtons.length - working) + (cta && !cta.works ? 1 : 0);
  const status = problems === 0 ? "ok" : "issues";

  // UK spelling / grammar mistakes in the page's text (desktop only, null on mobile)
  const grammarIssues: GrammarIssue[] | null = Array.isArray(run.grammarIssues) ? run.grammarIssues : null;

  const report = {
    screenshot: run.screenshot ?? null,
    uiIssues,
    quoteButtons,
    ctaCheck: run.ctaCheck ?? null,
    grammarIssues,
    messages: run.messages ?? [],
  };

  return {
    status,
    ui_issues: uiIssues,
    quote_buttons_found: quoteButtons.length,
    quote_buttons_working: working,
    quote_buttons: quoteButtons.map(b => ({
      label: String(b.label ?? "").trim().slice(0, 80),
      position: b.position ?? null,
      works: !!b.works,
      outcome: String(b.outcome ?? "").slice(0, 200),
      // A button that doesn't work: the page with it marked in red
      ...(b.works ? {} : { picture: typeof b.picture === "string" ? b.picture : null, box: b.box ?? null }),
    })),
    cta,
    grammar_issues: grammarIssues,
    landing_url: run.landingUrl ?? null,
    also_checked_url: run.alsoCheckedUrl ?? null,
    error: null,
    report_id: await saveReport(supabase, funnelId, "ui", viewport, status, report),
  };
}

// Same as syncFunnelTest, for the landing page check: saved only once, whoever asks
export async function syncUiCheck(
  supabase: SupabaseClient,
  funnel: any
): Promise<{ funnel: any; message?: string }> {
  if (funnel.ui_status !== "running") return { funnel };
  return withSyncLock(`ui:${funnel.id}`, async () => {
    const row = await freshFunnel(supabase, funnel);
    return syncUiCheckNow(supabase, row);
  });
}

async function syncUiCheckNow(
  supabase: SupabaseClient,
  funnel: any
): Promise<{ funnel: any; message?: string }> {
  if (funnel.ui_status !== "running" || !funnel.ui_run_id) {
    return { funnel };
  }

  const statusRes = await funnelTesterFetch(`/check-ui-batch/${encodeURIComponent(funnel.ui_run_id)}/status`);

  let update: Record<string, unknown>;

  if (statusRes.status === 404) {
    update = { ui_status: "error", ui_results: null };
  } else if (!statusRes.ok) {
    throw new Error(`Funnel tester responded with status ${statusRes.status}`);
  } else {
    const batch = await statusRes.json();
    const item = batch.items?.[0] ?? {};

    const active = VIEWPORTS.find(v => item[v]?.status === "running") ?? VIEWPORTS.find(v => item[v]?.status === "queued");
    if (active && !batch.done) {
      const messages: string[] = item[active]?.messages || [];
      return { funnel, message: `${deviceLabel(active)}: ${messages[messages.length - 1] || "Starting..."}` };
    }

    const results = {} as Record<Viewport, UiViewportResult>;
    for (const v of VIEWPORTS) results[v] = await readUiResult(supabase, funnel.id, v, item[v]);
    const all = VIEWPORTS.map(v => results[v]);

    update = {
      ui_status: all.some(r => r.status === "issues") ? "issues" : all.some(r => r.status === "error") ? "error" : "ok",
      ui_results: results,
    };
  }

  update.ui_checked_at = new Date().toISOString();
  const { data: updated, error } = await supabase
    .from("funnels")
    .update(update)
    .eq("id", funnel.id)
    .select()
    .single();
  if (error) throw error;

  return { funnel: updated };
}

// Talk to the backend, turning "not running" into a readable message. timeoutMs: the
// daily quick check answers in ~30s, everything else straight away
export async function funnelTesterFetch(path: string, init?: RequestInit, timeoutMs = 15000) {
  const headers = new Headers(init?.headers);
  if (FUNNEL_TESTER_API_KEY) headers.set("Authorization", `Bearer ${FUNNEL_TESTER_API_KEY}`);

  let res: Response;
  try {
    res = await fetch(`${FUNNEL_TESTER_URL}${path}`, {
      ...init,
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    const error: any = new Error(
      TESTER_CONNECTED
        ? `Funnel tester backend is not reachable at ${FUNNEL_TESTER_URL}. Start it with "npm run tester" (or "npm run dev:all" for the app and tester together).`
        : "This site has no funnel tester connected, so funnel tests can't run from here. Run them from the app on the computer that runs the tester (http://localhost:3000) - the results show here too. To run them from this site, set FUNNEL_TESTER_URL."
    );
    error.code = "TESTER_OFFLINE";
    throw error;
  }
  if (res.status === 401) {
    throw new Error("The funnel tester rejected the API key. FUNNEL_TESTER_API_KEY must match on both sides.");
  }
  return res;
}
