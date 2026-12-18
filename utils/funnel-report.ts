// How funnel-tester results are read and labelled. Ported from the funnel-tester
// project's own dashboard (frontend/app/page.tsx, issues/page.tsx, reports/format.ts,
// reports/[file]/page.tsx) and its backend's /reports-detail, so this app shows a
// run the same way that tool does. Safe to
// import on the client and the server.
import { catalogEntry, classifyFailure, issueFingerprint, type IssueCode, type IssueSeverity, type IssueWho } from "@/tester/src/issueCatalog";
import type { JourneyStep, PageProblem } from "@/tester/src/journey";

export interface PlannedActionLike {
  type: string;
  selector: string;
  value?: string;
  frame?: number;
}

// A results-page button that leads to paying - sites rarely say "checkout":
// "Secure your online price", "Buy now", "Book & pay"...
export const CHECKOUT_BUTTON = /checkout|check out|secure your (online )?price|buy now|book (&|and) pay|pay (now|deposit|online)|reserve|place (your )?order|lock in/i;

// The checkout's payment, by the site's Stripe mode. Live: a test can't (and
// mustn't) pay, so the payment isn't tested - checkout still counts as working.
// Test key on a live site: real customers' cards are refused - worth fixing.
export const STRIPE_LIVE_NOTE = "Stripe is live - a test can't pay there, so the payment isn't tested (checkout still counts as working)";
export const STRIPE_TEST_KEY_NOTE = "Stripe uses a TEST key on the live site - real customers can't pay until the live key is put back";

// A button or link that pays or opens a payment page ("Make A Payment", "Pay by
// card", "Place order") - the tester never clicks these, so they're left out of the
// results-page button counts (same words as the tester's PAYMENT_LABEL)
export const PAYMENT_BUTTON =
  /make (a )?payment|^\s*pay\b|\bpay (now|by card|online|deposit|invoice|in full|securely|with)|place (your )?order|complete (your )?(purchase|order|payment)|confirm (&|and) pay/i;

// Results-page buttons that don't count either way: payment links (never clicked -
// a test never pays) and phone / email links (they do nothing in a test browser;
// seen on Cambridge Solar: "Call to discuss" was a link to 01223 912224)
export function uncountedButton(b: { label: string; selector?: string }): boolean {
  return PAYMENT_BUTTON.test(b.label) || /tel:|mailto:|(\d[\s()-]?){10,}/i.test(b.selector ?? "");
}

export interface FinalActionLike {
  label: string;
  selector?: string;
  screenshot: string | null;
  resultingUrl: string;
  error: string | null;
  warning: string | null;
  // For a button whose form was sent: whether the site said an email went out
  emailNote?: string | null;
  nestedActions?: FinalActionLike[];
}

// One results-page button for the funnel row: its name, whether it worked, and
// what happened in a few plain words
export interface ResultsButton {
  label: string;
  ok: boolean;
  note: string;
}

// A button that picks one of several products on the results page ("Pick", "Select",
// "Choose") - counted as working: the test often can't reach the one it saw (seen on
// Cambridge Solar Battery: "Pick" wasn't visible on desktop)
const PRODUCT_CHOICE_BUTTON = /^\s*(pick|select|choose)\b/i;

// Whether a results-page button worked. A checkout button ("Secure your online
// price", "Buy now"...) works when it opens the checkout page - whether the test
// payment there went through is shown on its own ("payment not paid"). Seen on ACF
// Air Conditioning: checkout opened fine on desktop, but filling it in didn't
// finish, and the button was reported as not working.
export function resultsButtonWorked(b: FinalActionLike, payment?: string | null): boolean {
  if (PRODUCT_CHOICE_BUTTON.test(b.label)) return true;
  if (CHECKOUT_BUTTON.test(b.label)) {
    if (payment === "Paid (test)") return true;
    if (!b.error && /checkout|basket|cart|payment|order/i.test(b.resultingUrl)) return true;
  }
  // The button opened its pop-up / next step and only the form there wasn't sent -
  // results-page buttons are only checked to open (tests from before that rule
  // tried to fill those forms in; seen on CD-ME Battery: "Save Quote", "Next")
  if (!b.error && b.warning && /follow-up form .* never actually completed/i.test(b.warning)) return true;
  return !b.error && !b.warning;
}

export function resultsButtonNote(b: FinalActionLike, worked: boolean): string {
  if (worked) {
    if (PRODUCT_CHOICE_BUTTON.test(b.label) && b.error) return "product choice - counted as working";
    if (/\/(checkout|payment)/i.test(b.resultingUrl) || CHECKOUT_BUTTON.test(b.label)) return "opened checkout";
    if (b.warning && /follow-up form/i.test(b.warning)) return "opened (its form isn't sent by the test)";
    return "opened";
  }
  const problem = `${b.error ?? ""} ${b.warning ?? ""}`;
  if (/never actually completed|form wasn't sent/i.test(problem)) return "opened, but its form wasn't sent";
  if (/nothing opened|didn't change at all|no change/i.test(problem)) return "clicked, but nothing happened";
  if (/no visible element|not found|timed? ?out|could not navigate back/i.test(problem)) return "couldn't be clicked";
  if (/error page|404|answers [45]\d\d/i.test(problem)) return "opens an error page";
  const first = problem.trim().split(/(?<=[.!?])\s/)[0] ?? "";
  return first.length > 90 ? `${first.slice(0, 87)}…` : first || "needs a look";
}

// A short note on whether submitting the QUOTE FORM sent an email, from the site's
// own reply - e.g. {"success":true,"message":"Data Saved Successfully & Both Emails
// Sent Successfully!"}. The first such reply in the walk is the quote form's (the
// results-page buttons' forms come after it). Null when the form wasn't submitted.
export function quoteFormEmailNote(report: Pick<WalkReport, "completed" | "apiCalls">): string | null {
  for (const call of report.apiCalls ?? []) {
    const m = call.match(/^2\d\d POST \S+ -> ([\s\S]*)$/);
    if (!m || !/"success"\s*:\s*true/i.test(m[1])) continue;
    const message = m[1].match(/"message"\s*:\s*"([^"]{1,140})"/)?.[1];
    if (message && /e-?mails?/i.test(message)) return `Email sent - the site said: "${message.trim()}"`;
  }
  return report.completed ? "No email confirmation from the site" : null;
}

// One saved walk (WalkResult in the backend's aiWalker.ts)
export interface WalkReport {
  startUrl: string;
  viewport: "desktop" | "mobile";
  completed: boolean;
  failure: string | null;
  steps: {
    stepNumber: number;
    url: string;
    reasoning: string;
    actions: PlannedActionLike[];
    actionWarnings: string[];
    screenshot: string;
    tracking?: { gtmPresent: boolean; gtagPresent: boolean };
    uiIssues: string[];
    /** In plain words, from tester/src/journey.ts; not in older reports */
    journey?: JourneyStep;
    /** Broken pictures and links first seen on this step, each marked on a picture */
    problems?: PageProblem[];
  }[];
  consoleErrors: string[];
  pageErrors: string[];
  apiCalls: string[];
  gtmPresentThroughout: boolean;
  gtagPresentThroughout: boolean;
  finalActions: FinalActionLike[];
  // Reports from before this was recorded don't have it
  diagnostics?: RunDiagnosticsLike;
}

// Mirrors RunDiagnostics in tester/src/diagnostics.ts
export interface RunDiagnosticsLike {
  outcome: "passed" | "flaky" | "failed" | "not_submitted" | "stopped";
  reason: string | null;
  lastStep: number;
  lastStepUrl: string | null;
  failingScreenshot: string | null;
  trace: string | null;
  otpNumber: string | null;
  twilioErrorCode: number | null;
  retries: { step: number; what: string; why: string }[];
  overlays: { step: number; target: string; blocker: string; dismissed: string | null }[];
  sameAnswersAsOtherDevice: boolean | null;
}

// The part of it kept with each device's result, for the "Results by device" table
export interface RunDigest {
  outcome: RunDiagnosticsLike["outcome"];
  reason: string | null;
  last_step: number;
  last_step_url: string | null;
  screenshot: string | null;
  trace: string | null;
  otp_number: string | null;
  twilio_error: number | null;
  retries: number;
  retry_notes: string[];
  blocker: string | null;
  same_answers: boolean | null;
}

export function digestRun(report: WalkReport): RunDigest | null {
  const d = report.diagnostics;
  if (!d) return null;
  return {
    outcome: d.outcome,
    reason: d.reason,
    last_step: d.lastStep,
    last_step_url: d.lastStepUrl,
    // A run that didn't fail links its last step's picture
    screenshot: d.failingScreenshot ?? report.steps?.[report.steps.length - 1]?.screenshot ?? null,
    trace: d.trace,
    otp_number: d.otpNumber,
    twilio_error: d.twilioErrorCode,
    retries: d.retries.length,
    retry_notes: d.retries.slice(0, 6).map(r => `Step ${r.step}: ${r.what} - ${r.why}`),
    blocker: d.overlays[d.overlays.length - 1]?.blocker ?? null,
    same_answers: d.sameAnswersAsOtherDevice,
  };
}

// Safe mode ended the run on purpose, just before the contact details were sent
const SAFE_STOP = /^Stopped by safe mode/i;
export const stoppedBySafeMode = (failure: string | null | undefined) => SAFE_STOP.test(failure ?? "");

// A whole test that safe mode ended on every device: neither working nor failing
export function onlySafeStops(f: { test_status: string | null; test_results: Partial<Record<string, { failure: string | null }>> | null }): boolean {
  const results = Object.values(f.test_results ?? {});
  return f.test_status === "error" && results.length > 0 && results.every(r => stoppedBySafeMode(r?.failure));
}

// A test that was cut off (the tester restarted, its browser closed, or someone pressed
// Stop) says nothing about the website: it is never counted as failing, only "run again"
const CUT_OFF = /^Stopped by user|interrupted|tester restarted|browser (window )?(was )?closed|Target (page, context or browser )?(has been )?closed/i;
export const isCutOff = (failure: string | null | undefined) => CUT_OFF.test(failure ?? "");

/** Every device of the last test was cut off, or the whole test was (nothing else failed). */
export function wasCutOff(f: { test_status: string | null; test_failure?: string | null; test_results: Partial<Record<string, { failure: string | null }>> | null }): boolean {
  if (f.test_status !== "error" && f.test_status !== "failed") return false;
  // The whole test was cut off (its device results, if any, are from an older test)
  if (/^(Test was interrupted|Stopped by user)/i.test(f.test_failure ?? "")) return true;
  const results = Object.values(f.test_results ?? {}).filter((r): r is { failure: string | null } => !!r);
  if (results.length === 0) return isCutOff(f.test_failure);
  // Safe mode stopping on one device and the other cut off: still nothing failed
  return results.some(r => isCutOff(r.failure)) && results.every(r => isCutOff(r.failure) || stoppedBySafeMode(r.failure));
}

// Did this device reach the thank-you page?
export type DeviceOutcome = "yes" | "flaky" | "no" | "not_submitted" | "stopped";
export function deviceOutcome(r: { status: string; failure: string | null; run?: RunDigest | null }): DeviceOutcome {
  if (r.status === "passed") return r.run?.outcome === "flaky" ? "flaky" : "yes";
  if (stoppedBySafeMode(r.failure)) return "not_submitted";
  if (isCutOff(r.failure)) return "stopped";
  return "no";
}

// ---------------------------------------------------------------------------
// Failure text (reports/format.ts)
// ---------------------------------------------------------------------------

export interface ParsedFailure {
  /** Short, human-readable summary - starts with "Step N: " when a step number is known. */
  headline: string;
  /** The original failure string, shown behind "Technical details". */
  raw: string;
  /** The actions the failed plan was attempting, when the message embeds them. */
  actions: PlannedActionLike[] | null;
}

// The walker embeds JSON.stringify(actions) in the failure string; selectors such as
// :has-text("Combi Boiler") contain parentheses, so find the array's real closing
// bracket by tracking depth and string state rather than the next ")".
function extractLeadingJsonArray(s: string, startIdx: number): { json: string; endIdx: number } | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIdx; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "[" || ch === "{") depth++;
    else if (ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) return { json: s.slice(startIdx, i + 1), endIdx: i };
    }
  }
  return null;
}

export function parseFailure(raw: string | null | undefined): ParsedFailure | null {
  if (!raw) return null;

  const actionExecMatch = raw.match(/^Action execution failed at step (\d+) \(/);
  if (actionExecMatch) {
    const found = extractLeadingJsonArray(raw, actionExecMatch[0].length - 1);
    if (found) {
      const errMsg = raw.slice(found.endIdx + 1).replace(/^\):\s*/, "").replace(/^Error:\s*/, "");

      let actions: PlannedActionLike[] | null = null;
      try {
        const parsed = JSON.parse(found.json);
        if (Array.isArray(parsed)) actions = parsed;
      } catch {
        // keep the raw string as the fallback
      }

      const headline = /^Every action failed:/.test(errMsg)
        ? `All ${actions?.length ?? "several"} action(s) planned for this step could not be found on the page (fields/buttons were gone by the time we tried to use them).`
        : errMsg;
      return { headline: `Step ${actionExecMatch[1]}: ${headline}`, raw, actions };
    }
  }

  return { headline: raw, raw, actions: null };
}

const ACTION_VERB: Record<string, string> = { fill: "Fill", check: "Check", click: "Click", select: "Select" };

export function formatAction(a: PlannedActionLike): string {
  const verb = ACTION_VERB[a.type] ?? a.type;
  const frame = a.frame !== undefined && a.frame !== 0 ? ` (frame ${a.frame})` : "";
  if (a.type === "fill" || a.type === "select") return `${verb} ${a.selector} → "${a.value ?? ""}"${frame}`;
  return `${verb} ${a.selector}${frame}`;
}

// ---------------------------------------------------------------------------
// Categories and known limitations (issues/page.tsx, backend /reports-detail)
// ---------------------------------------------------------------------------

export type FailureCategory =
  | "Passed"
  | "Site request failing"
  | "Site broken"
  | "OTP blocked"
  | "Postcode/address blocked"
  | "Form/submit issue"
  | "AI planning error"
  | "Max steps exceeded"
  | "Crashed"
  | "Blocked (other)"
  | "Not submitted (safe mode)"
  | "Other failure";

export function categorize(completed: boolean, failure: string | null): FailureCategory {
  if (completed || !failure) return "Passed";
  if (/\| Site code error:|^Funnel page not found|^Site (security certificate problem|not reachable|too slow)/i.test(failure)) return "Site broken";
  if (stoppedBySafeMode(failure)) return "Not submitted (safe mode)";
  if (/OTP (required|blocked|limit)/i.test(failure)) return "OTP blocked";
  if (/postcode|address/i.test(failure)) return "Postcode/address blocked";
  if (/AI planning failed/i.test(failure)) return "AI planning error";
  if (/Exceeded max steps/i.test(failure)) return "Max steps exceeded";
  if (/Walk crashed|Test crashed/i.test(failure)) return "Crashed";
  if (/submit|form/i.test(failure)) return "Form/submit issue";
  if (/^Blocked at step/i.test(failure)) return "Blocked (other)";
  return "Other failure";
}

export const CATEGORY_CLASS: Record<FailureCategory, string> = {
  "Not submitted (safe mode)": "bg-muted text-muted-foreground",
  Passed: "bg-green-100 text-green-700 dark:bg-green-950 dark:text-green-400",
  "Site request failing": "bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-400",
  "Site broken": "bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-400",
  "OTP blocked": "bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-400",
  "Postcode/address blocked": "bg-orange-100 text-orange-700 dark:bg-orange-950 dark:text-orange-400",
  "Form/submit issue": "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-400",
  "AI planning error": "bg-yellow-100 text-yellow-700 dark:bg-yellow-950 dark:text-yellow-400",
  "Max steps exceeded": "bg-muted text-muted-foreground",
  Crashed: "bg-red-200 text-red-800 dark:bg-red-950 dark:text-red-300",
  "Blocked (other)": "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-400",
  "Other failure": "bg-muted text-muted-foreground",
};

// A real, confirmed constraint outside our control (vs. the tool or the site failing)
export function detectKnownLimitation(
  failure: string | null,
  steps: { actionWarnings?: string[] }[] = []
): string | null {
  if (failure && /OTP blocked at step \d+ by Twilio's content filter/i.test(failure)) {
    return "Twilio is redacting the OTP code before it reaches us (Error 30038) - needs Twilio Support to lift this restriction, not a code fix.";
  }
  if (failure && /OTP required at step \d+ but no code arrived/i.test(failure)) {
    return 'No OTP SMS reached our Twilio number in time - the site may not have sent it (e.g. its own "too many OTP requests" rate limit) or may have rejected the number.';
  }
  if (failure && /Navigated off the original site/i.test(failure)) {
    return "The site itself navigated to a different domain mid-funnel.";
  }
  const reformatWarning = steps.flatMap(s => s.actionWarnings ?? []).find(w => /was reformatted/i.test(w));
  if (reformatWarning) {
    return `The site's own JS reformatted a field after filling it (auto-corrected, but the site may still reject the result): ${reformatWarning}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// The site's own requests failing (our addition)
// ---------------------------------------------------------------------------

// Server-side error messages that mean the site's own code broke, whatever the status
const SERVER_ERROR_TEXT = /error in your SQL syntax|SQLSTATE\[|mysqli?_|Fatal error:|Uncaught (?:Exception|Error|TypeError)|Parse error:|Warning: [a-z_]+\(\)|There has been a critical error on this website/i;

export interface SiteRequestProblem {
  status: number;
  method: string;
  path: string;
  count: number;
  /** The server's own message, e.g. "Your session has expired. Please reload the page and try again." */
  message: string | null;
  /** "METHOD url" without the query - only used while detecting */
  request?: string;
}

// The walker records every XHR/fetch as "STATUS METHOD URL -> body". When the walk
// fails, an error from the site's own server (e.g. its postcode lookup answering
// 403 "session expired") is usually the real reason - the AI only sees an empty
// dropdown and calls it "blocked". Third-party trackers are ignored: their errors
// (a duplicate-lead 409 from a CRM pixel, say) don't stop the form.
// Services the client sites' quote forms and SMS codes run on - their errors stop
// the form just like the site's own
const FORM_PROVIDER_HOST = /(^|\.)(quoteform\.ai|webuildapi\.com|quotebuilderpro\.com)$/i;

export function detectSiteRequestProblem(report: Pick<WalkReport, "startUrl" | "apiCalls">): SiteRequestProblem | null {
  let siteHost: string;
  try {
    siteHost = new URL(report.startUrl).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }

  const byEndpoint = new Map<string, SiteRequestProblem>();
  // Where each request last failed and last worked: one that worked again later
  // didn't stop the form. Seen on Nicholson Heating: the postcode search refused
  // an empty search at step 1 (400 "Search term required"), worked at step 18,
  // and was still reported as why the form failed at step 25.
  const lastFailedAt = new Map<string, number>();
  const lastWorkedAt = new Map<string, number>();
  const calls = report.apiCalls ?? [];
  for (let index = 0; index < calls.length; index++) {
    const m = calls[index].match(/^(\d{3}) (\w+) (\S+) -> ([\s\S]*)$/);
    if (!m) continue;
    const status = Number(m[1]);
    // Some servers answer "200 OK" with the error in the body - seen in practice: a
    // quote form's own save endpoint returning "You have an error in your SQL syntax"
    // when the address contained an apostrophe ("King's Road")
    const errorBody = SERVER_ERROR_TEXT.exec(m[4]);
    if (status < 400 && !errorBody) {
      lastWorkedAt.set(`${m[2]} ${m[3].split("?")[0]}`, index);
      continue;
    }
    lastFailedAt.set(`${m[2]} ${m[3].split("?")[0]}`, index);
    let url: URL;
    try {
      url = new URL(m[3]);
    } catch {
      continue;
    }
    // The site itself, or the quote-form provider its form runs on (seen: Quote
    // Form's api.quoteform.ai answering 404 "Client not found", which left the
    // phone-verify page loading forever)
    const host = url.hostname.replace(/^www\./, "");
    if (host !== siteHost && !FORM_PROVIDER_HOST.test(host)) continue;
    // Harmless "nothing to show" replies the provider gives on working forms
    // (e.g. 404 "No data found for thermostat filters") aren't problems
    if (status === 404 || status === 400) {
      if (/no data found|not found for/i.test(m[4]) && !/client not found/i.test(m[4])) continue;
    }

    let message: string | null = null;
    if (errorBody) {
      message = m[4].slice(errorBody.index, errorBody.index + 160).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    } else {
      try {
        const body = JSON.parse(m[4]);
        message = body?.data?.message ?? body?.message ?? body?.error ?? null;
      } catch {
        const text = m[4].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        message = text && text !== "(could not read body)" ? text.slice(0, 160) : null;
      }
    }

    const key = `${status} ${m[2]} ${url.pathname}`;
    const existing = byEndpoint.get(key);
    if (existing) existing.count++;
    else byEndpoint.set(key, { status, method: m[2], path: url.pathname, count: 1, message, request: `${m[2]} ${m[3].split("?")[0]}` });
  }

  let worst: SiteRequestProblem | null = null;
  byEndpoint.forEach(p => {
    const request = p.request ?? "";
    if ((lastWorkedAt.get(request) ?? -1) > (lastFailedAt.get(request) ?? -1)) return;
    if (!worst || p.count > worst.count) worst = p;
  });
  if (worst) delete (worst as SiteRequestProblem).request;
  return worst;
}

export function describeSiteRequestProblem(p: SiteRequestProblem): string {
  const times = p.count === 1 ? "once" : `${p.count} times`;
  const said = p.message ? `, saying "${p.message.replace(/[.!?\s]+$/, "")}"` : "";
  if (p.status < 400) {
    const sql = p.message && /SQL syntax|SQLSTATE|mysql/i.test(p.message)
      ? " A database error triggered by normal form input usually means the form builds its SQL from raw text (unsafe, and open to SQL injection) - the site's developer should switch it to parameterised queries."
      : "";
    return `The website's own server hit an error handling its request to ${p.path} ${times}${said}.${sql} This is a problem on the site itself, so real visitors are likely hitting it too.`;
  }
  // WordPress answers "-1" (or "0") with 403 when a form's security token (nonce)
  // is out of date - nearly always because the page is served from a cache. Seen
  // on a quote form's postcode lookup: every search refused, no addresses ever came up.
  if (/admin-ajax\.php$/i.test(p.path) && (p.status === 403 || p.status === 400) && /^-?[01]?$/.test((p.message ?? "").trim())) {
    return `The website's form refused its own request to ${p.path} ${times} (error ${p.status}, "${(p.message ?? "").trim() || "empty"}"): WordPress's security check failed because the page's security token is out of date - nearly always because the quote page is being cached. Real visitors hit this too (e.g. the postcode search finds no addresses). Fix: exclude the quote page from page caching (WP Rocket, LiteSpeed, Cloudflare, the host's cache) or have the form fetch a fresh token.`;
  }
  return `The website's own server rejected its request to ${p.path} ${times} with error ${p.status}${said}. This is a problem on the site itself, so real visitors are likely hitting it too.`;
}

// ---------------------------------------------------------------------------
// Plain-English explanations for every failure (our addition)
// ---------------------------------------------------------------------------

export type ProblemOwner = "website" | "tester" | "setup" | "unclear" | "stopped";

export interface Explanation {
  /** The issue code (tester/src/issueCatalog.ts) */
  code: IssueCode;
  /** Whose side it is on: the client's website, the tester itself, our setup, or nobody (stopped on purpose) */
  owner: ProblemOwner;
  /** One short plain line from the catalog, e.g. "No addresses came up for the postcode" */
  title: string;
  /** What happened this time, in plain words (the catalog's "why" when there are no details) */
  what: string;
  /** Why this happens, in one or two simple sentences */
  why: string;
  /** What to do, as numbered steps */
  steps: string[];
  /** The steps as one line ("1. ... 2. ...") */
  fix: string;
  /** Who does it: you, Poornima, the client's website, or a tester bug */
  who: IssueWho;
  severity: IssueSeverity;
  /** A state such as safe mode, not a problem */
  notAnIssue: boolean;
  /** What the tester saw this time (may be empty) */
  detail: string;
  /** For the known-issue memory: same code and same stable details = same fingerprint */
  fingerprint: string;
}

export const OWNER_LABEL: Record<ProblemOwner, string> = {
  website: "Problem on the website",
  tester: "Tester problem - not the website",
  setup: "Setup problem",
  unclear: "Needs checking - could be the site or the tester",
  stopped: "Stopped",
};

// Turns whatever a failed test left behind - the walker's failure text, a crash
// message, and any error from the site's own server - into one clear explanation.
// The texts come from the issue catalog (tester/src/issueCatalog.ts), the one place
// that explains every issue; this only adds what the tester saw this time.
export function explainFailure(failure: string | null | undefined, siteProblem?: string | null): Explanation | null {
  const classified = classifyFailure(failure, siteProblem);
  if (!classified) return null;
  return explainIssue(classified.code, classified.detail, classified.subject);
}

/** An issue code (with this time's details) explained from the catalog. */
export function explainIssue(code: string, detail = "", subject = ""): Explanation {
  const c = catalogEntry(code);
  return {
    code: c.code,
    owner: c.area,
    title: c.title,
    what: detail || c.why,
    why: c.why,
    steps: c.steps,
    fix: c.steps.map((s, i) => `${i + 1}. ${s}`).join(" "),
    who: c.who,
    severity: c.severity,
    notAnIssue: !!c.notAnIssue,
    detail,
    fingerprint: issueFingerprint(c.code, subject),
  };
}

// ---------------------------------------------------------------------------
// The four stages of a funnel test, each ticked or crossed
// ---------------------------------------------------------------------------

/** ok / failed, "none" = not part of this funnel (no SMS step, no results buttons),
 * "pending" = not reached, "safe" = not reached because safe mode stopped the test before
 * it submitted (on purpose, not a fault), "unknown" = a test from before this was recorded */
export type StageState = "ok" | "failed" | "none" | "pending" | "safe" | "unknown";

/** The words shown for a stage safe mode stopped before */
export const SAFE_STOP_WORDS = "Not tested (stopped before Submit)";
export type StageKey = "form" | "otp" | "results" | "buttons";
export type FunnelStages = Record<StageKey, StageState>;

// What's shown: three stages. Save quote and Checkout live on the thank-you /
// results page, so they're part of its stage ("buttons" is kept for details).
export const STAGES: { key: StageKey; label: string; short: string }[] = [
  { key: "form", label: "Quote form", short: "Quote form" },
  { key: "otp", label: "Verify (SMS code)", short: "Verify" },
  { key: "results", label: "Thank-you page, incl. Save quote & Checkout", short: "Thank-you page" },
];

const OTP_FAILURE = /OTP|SMS code|verification code/i;

// Every funnel must have Google Tag Manager; a quote form without it isn't working
export const GTM_MISSING = "Google Tag Manager (GTM) not found on the quote form";
// Not when the site never showed its page at all (a firewall block page, or the site
// unreachable): there was no quote form to look for Google Tag Manager on
export const gtmMissing = (result: { gtm_found?: boolean | null; failure?: string | null } | null | undefined) =>
  result?.gtm_found === false && !/^(Blocked by the site's firewall|Site not reachable|Site too slow)/.test(result.failure ?? "");

// From one device's result: did it get through the form, the SMS code, to the
// thank-you/results page, and did the results-page buttons work?
export function deriveStages(result: {
  status: string;
  failure: string | null;
  /** Whether the walk reached an SMS-code screen; null for tests from before it was recorded */
  otp_seen?: boolean | null;
  results_buttons?: { ok: number; total: number } | null;
}): FunnelStages {
  const completed = result.status === "passed";
  const failure = result.failure ?? "";
  const stopped = /^Stopped by safe mode/i.test(failure) || isCutOff(failure);
  const otpSeen = result.otp_seen ?? null;
  const otpFailed = !completed && !stopped && OTP_FAILURE.test(failure);
  // Safe mode filled the form and stopped on purpose right before sending it
  if (SAFE_STOP.test(failure)) {
    // Nothing was sent, so nobody knows yet whether a code is asked for
    return { form: "ok", otp: "safe", results: "safe", buttons: "safe" };
  }

  const form: StageState = completed || otpFailed || (otpSeen && !stopped) ? "ok" : stopped ? "pending" : "failed";
  const otp: StageState = otpFailed
    ? "failed"
    : otpSeen === true
      ? "ok"
      : otpSeen === null
        ? form === "ok" ? "unknown" : "pending"
        : completed
          ? "none"
          : "pending";
  const buttons: StageState = !completed
    ? "pending"
    : !result.results_buttons
      ? "unknown"
      : result.results_buttons.total === 0
        ? "none"
        : result.results_buttons.ok === result.results_buttons.total
          ? "ok"
          : "failed";
  // The thank-you page counts as working only if its Save quote / Checkout buttons did too
  const results: StageState = completed
    ? buttons === "failed" ? "failed" : "ok"
    : form === "ok" && otp !== "failed" && !stopped
      ? "failed"
      : "pending";
  return { form, otp, results, buttons };
}

// Desktop and mobile together: a stage failed if it failed on either device,
// passed only if it passed on both
export function combineStages(list: FunnelStages[]): FunnelStages | null {
  if (list.length === 0) return null;
  if (list.length === 1) return list[0];
  const pick = (key: StageKey): StageState => {
    const states = list.map(s => s[key]);
    if (states.includes("failed")) return "failed";
    if (states.every(s => s === "ok")) return "ok";
    if (states.includes("pending")) return "pending";
    if (states.includes("safe")) return "safe";
    if (states.every(s => s === "none")) return "none";
    if (states.includes("ok") && states.every(s => s === "ok" || s === "none")) return "ok";
    return "unknown";
  };
  return { form: pick("form"), otp: pick("otp"), results: pick("results"), buttons: pick("buttons") };
}

// What the Issues page needs from one walk - the fields the backend's
// /reports-detail returns - small enough to store alongside the full report
export interface WalkSummary {
  completed: boolean;
  failure: string | null;
  category: FailureCategory;
  knownLimitation: string | null;
  // Plain-English description of the site's own request failing, when the walk failed
  siteProblem?: string | null;
  uiIssueCount: number;
  trackingOk: boolean;
  steps: number;
}

export function summarizeWalk(report: WalkReport): WalkSummary {
  const steps = Array.isArray(report.steps) ? report.steps : [];
  const completed = !!report.completed;
  const failure = report.failure ?? null;
  const problem = completed ? null : detectSiteRequestProblem(report);
  return {
    completed,
    failure,
    category: problem ? "Site request failing" : categorize(completed, failure),
    knownLimitation: completed ? null : detectKnownLimitation(failure, steps),
    siteProblem: problem ? describeSiteRequestProblem(problem) : null,
    uiIssueCount: steps.reduce((sum, s) => sum + (s.uiIssues?.length ?? 0), 0),
    trackingOk: !!(report.gtmPresentThroughout && report.gtagPresentThroughout),
    steps: steps.length,
  };
}

// ---------------------------------------------------------------------------
// Summary cards (reports/[file]/page.tsx)
// ---------------------------------------------------------------------------

export type Tone = "good" | "warn" | "bad" | "neutral";

export interface SummaryItem {
  title: string;
  value: string;
  note: string;
  tone: Tone;
}

export function flattenFinalActions(actions: FinalActionLike[] = []): FinalActionLike[] {
  return actions.flatMap(a => [a, ...flattenFinalActions(a.nestedActions)]);
}

export function buildSummary(report: WalkReport): SummaryItem[] {
  const steps = report.steps ?? [];
  const recorded = steps.length > 0;
  const failure = report.failure ?? "";

  const otpSteps = steps.filter(s => /_otp\.png$/.test(s.screenshot));
  const otp: SummaryItem = /OTP blocked/i.test(failure)
    ? { title: "OTP", value: "Blocked", note: "Twilio filtered the code", tone: "bad" }
    : /OTP required|OTP code .* received but|Failed to submit OTP/i.test(failure)
      ? { title: "OTP", value: "Failed", note: "Code not entered", tone: "bad" }
      : otpSteps.length > 0
        ? { title: "OTP", value: "Auto-filled", note: "SMS code entered", tone: "good" }
        : SAFE_STOP.test(failure)
          ? { title: "OTP", value: "Not tested", note: "Stopped before Submit", tone: "neutral" }
          : { title: "OTP", value: "Not needed", note: "No SMS step", tone: "neutral" };

  const trackingOk = report.gtmPresentThroughout && report.gtagPresentThroughout;
  const tracking: SummaryItem = !recorded
    ? { title: "Tracking", value: "Not checked", note: "No steps ran", tone: "neutral" }
    : trackingOk
      ? { title: "Tracking", value: "GTM + gtag", note: "On every step", tone: "good" }
      : {
          title: "Tracking",
          value: "Missing",
          note: [!report.gtmPresentThroughout && "GTM", !report.gtagPresentThroughout && "gtag"].filter(Boolean).join(" + ") + " missing",
          tone: "bad",
        };

  const allButtons = flattenFinalActions(report.finalActions);
  const buttonsOk = allButtons.filter(b => !b.error && !b.warning).length;
  const buttons: SummaryItem = allButtons.length === 0
    ? { title: "Results buttons", value: "Not reached", note: "No results page", tone: "neutral" }
    : {
        title: "Results buttons",
        value: `${buttonsOk} / ${allButtons.length} OK`,
        note: buttonsOk === allButtons.length ? "All worked" : `${allButtons.length - buttonsOk} need a look`,
        tone: buttonsOk === allButtons.length ? "good" : "warn",
      };

  const paymentConfirmed = (report.apiCalls ?? []).some(c => /^200 POST \S*api\.stripe\.com\/v1\/payment_intents\/\S+\/confirm/.test(c));
  // Sites rarely label it "checkout" - e.g. "Secure your online price"
  const hasCheckout = allButtons.some(b => CHECKOUT_BUTTON.test(b.label));
  // The site's Stripe mode, from its publishable key (pk_live_ / pk_test_)
  const stripeMode = (report.apiCalls ?? []).map(c => c.match(/^\[payment-key\] Found a Stripe publishable key in (LIVE|TEST) mode/)?.[1]).find(Boolean);
  const payment: SummaryItem = paymentConfirmed
    ? { title: "Checkout payment", value: "Paid (test)", note: "Stripe confirmed", tone: "good" }
    : hasCheckout
      ? stripeMode === "LIVE"
        ? { title: "Checkout payment", value: "Live Stripe", note: STRIPE_LIVE_NOTE, tone: "neutral" }
        : stripeMode === "TEST"
          ? { title: "Checkout payment", value: "Stripe test key", note: STRIPE_TEST_KEY_NOTE, tone: "warn" }
          : { title: "Checkout payment", value: "Not paid", note: "Checkout opened - a test never pays on a live site", tone: "neutral" }
      : { title: "Checkout payment", value: "No checkout", note: "Nothing to pay", tone: "neutral" };

  const form: SummaryItem = report.completed
    ? { title: "Form", value: "Submitted", note: `${steps.length} steps`, tone: "good" }
    : { title: "Form", value: "Not finished", note: recorded ? `Stopped at step ${steps.length}` : "Did not start", tone: "bad" };

  // Whether submitting the quote form sent an email, from the site's own reply
  const emailNote = quoteFormEmailNote(report);
  const email: SummaryItem = !emailNote
    ? { title: "Email", value: "Not sent", note: "Form not submitted", tone: "neutral" }
    : emailNote.startsWith("Email sent")
      ? { title: "Email", value: "Sent", note: emailNote.replace(/^Email sent - the site said: /, "").slice(0, 60), tone: "good" }
      : { title: "Email", value: "Not confirmed", note: "The site didn't say", tone: "warn" };

  // No "Looks" item: design remarks aren't errors, so they aren't shown
  return [form, otp, email, tracking, buttons, payment];
}

export const TONE_CLASS: Record<Tone, { card: string; value: string; dot: string }> = {
  good: { card: "border-green-200 bg-green-50 dark:border-green-900 dark:bg-green-950/40", value: "text-green-700 dark:text-green-400", dot: "✓" },
  warn: { card: "border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40", value: "text-amber-700 dark:text-amber-400", dot: "!" },
  bad: { card: "border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/40", value: "text-red-700 dark:text-red-400", dot: "✕" },
  neutral: { card: "border-border bg-muted/40", value: "text-muted-foreground", dot: "–" },
};

// ---------------------------------------------------------------------------
// Live run progress (page.tsx)
// ---------------------------------------------------------------------------

export interface RunProgress {
  phase: string;
  detail: string;
  percent: number;
}

// Rough position in the walk, read from the walker's own progress messages. The
// form portion is an estimate (most funnels take ~20 steps); the results-page
// portion uses the real "testing final action i/N" count.
export function deriveProgress(messages: string[]): RunProgress {
  let phase = "Opening the site";
  let detail = "";
  let percent = 3;
  let step = 0;
  let topLevelButtons = 0;
  for (const m of messages) {
    let match: RegExpMatchArray | null;
    if ((match = m.match(/^step (\d+)\/\d+ - reading page/))) {
      step = Number(match[1]);
      phase = "Filling the form";
      detail = `Step ${step}`;
      percent = Math.max(percent, Math.min(70, 5 + step * 3.2));
    } else if (/OTP verification screen detected|polling Twilio for OTP/.test(m)) {
      phase = "Waiting for SMS code";
      detail = step ? `Step ${step}` : "";
    } else if (/^Waiting for OTP capacity/.test(m)) {
      phase = "Waiting for OTP capacity";
      detail = "Every test number is at its limit";
    } else if (/^OTP code received/.test(m)) {
      phase = "SMS code received";
      detail = step ? `Step ${step}` : "";
    } else if (/ - COMPLETE$/.test(m)) {
      phase = "Form submitted";
      detail = `${step} steps`;
      percent = Math.max(percent, 72);
    } else if ((match = m.match(/^found (\d+) final action button/)) && topLevelButtons === 0) {
      topLevelButtons = Number(match[1]);
    } else if ((match = m.match(/^testing final action (\d+)\/(\d+): "(.*)"/))) {
      phase = "Testing results-page buttons";
      detail = `${match[3]} (${match[1]} of ${match[2]})`;
      if (Number(match[2]) === topLevelButtons) {
        percent = Math.max(percent, 72 + (25 * (Number(match[1]) - 1)) / topLevelButtons);
      }
    } else if (/^filled Stripe/.test(m)) {
      phase = "Paying with Stripe test card";
    } else if (/ - BLOCKED:|^ABORT|^CRASHED/.test(m)) {
      phase = "Stopping - problem found";
    } else if (/^finished:/.test(m)) {
      phase = "Finishing up";
      percent = 99;
    }
  }
  return { phase, detail, percent };
}

export type LogKind = "complete" | "error" | "warning" | "otp" | "info";

export function classifyMessage(m: string): LogKind {
  if (/FAILED|ABORT|CRASHED/.test(m)) return "error";
  if (/\bCOMPLETE\b/.test(m)) return "complete";
  if (/OTP|Twilio/i.test(m)) return "otp";
  if (/WARNING|RETRY|was covered by|safe mode|blocked|had to bypass|had to be forced|skipped/.test(m)) return "warning";
  return "info";
}

export const LOG_STYLE: Record<LogKind, { icon: string; className: string }> = {
  complete: { icon: "✓", className: "text-green-400" },
  error: { icon: "✕", className: "text-red-400" },
  warning: { icon: "⚠", className: "text-amber-400" },
  otp: { icon: "📱", className: "text-violet-300" },
  info: { icon: "›", className: "text-gray-400" },
};

export function isWaitingForOtp(messages: string[]): boolean {
  return /polling Twilio for OTP|OTP verification screen detected/i.test(messages[messages.length - 1] ?? "");
}
