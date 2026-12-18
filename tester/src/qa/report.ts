/**
 * The QA Test Report of one run: PASS/FAIL per step, every issue with its severity,
 * request/response, probable cause and suggested fix, the email checks, the
 * "tracking seen, not sent" table, and the final verdict.
 *
 * Verdict rules:
 *  - any Critical issue                       -> "X issues found ❌ (N critical)"
 *  - Warnings only                            -> "X issues found ⚠️"
 *    (the same issue seen several times, e.g. one script error on every click, counts once)
 *  - otherwise, safe mode stopped before the submit -> "Stopped before submit (safe mode): ..."
 *  - otherwise, the payment was not tested    -> "⚠️ Passed up to payment: payment NOT TESTED"
 *    (NOT TESTED never counts as a pass)
 *  - otherwise                                -> "ALL GOOD ✅"
 */
import type { GuardResult } from "./guard";
import type { MessageCheck, Severity } from "./messageCheck";
import type { QaRunRecorder } from "./network";
import { EXPECTED_EVENTS, funnelTypeOf, parseExpected } from "./expectedEvents";
import { classifyFailure, ISSUE_CATALOG, REASON_CODE, type IssueCode } from "../issueCatalog";

export interface QaIssue {
  /** What explains this issue (issueCatalog.ts) */
  code: IssueCode;
  /** The stable part of its details, for the known-issue memory (issueFingerprint) */
  subject: string;
  /** The run's own failure (the dashboard already shows it as the test result) */
  fromRunFailure?: boolean;
  /** How many times this same issue was seen in the run (shown as "seen N times") */
  times?: number;
  step: number | null;
  name: string;
  what: string;
  severity: Severity;
  request: string | null;
  response: string | null;
  cause: string | null;
  fix: string | null;
}

export interface TrackingRow {
  event: string;
  source: "dataLayer" | "Google Analytics" | "Google Ads" | "Meta";
  steps: number[];
  count: number;
  fired: "once" | "more than once" | "not at all";
  /** Always false: test hits are never sent */
  sent: false;
}

export interface QaReport {
  mode: "qa-submit" | "safe";
  environment: "staging" | "live" | null;
  runId: string | null;
  identityUsed: boolean;
  guard: { asked: boolean; ok: boolean; reasons: string[] } | null;
  steps: { step: number; url: string; result: "PASS" | "FAIL"; note: string }[];
  submit: { status: "TESTED" | "NOT TESTED"; reason: string | null };
  payment: { status: "NOT TESTED"; reason: string };
  messages: MessageCheck | null;
  tracking: { funnelType: string; rows: TrackingRow[]; notVerified: string[]; tagManagersBlocked: boolean };
  blocked: { crm: number; finance: number; tracking: number; postcodeAnswers: number; leaksPrevented: number };
  issues: QaIssue[];
  verdict: string;
  verdictOk: boolean;
}

/**
 * One issue, explained from the catalog (issueCatalog.ts): its title, cause and fix
 * always come from there, so every issue in a report explains itself.
 */
function issue(
  code: IssueCode,
  o: { what: string; step?: number | null; subject?: string; severity?: Severity; request?: string | null; response?: string | null }
): QaIssue {
  const c = ISSUE_CATALOG[code];
  return {
    code,
    subject: o.subject ?? "",
    step: o.step ?? null,
    name: c.title,
    what: o.what,
    severity: o.severity ?? c.severity,
    request: o.request ?? null,
    response: o.response ?? null,
    cause: c.why,
    fix: c.steps.map((s, i) => `${i + 1}. ${s}`).join(" "),
  };
}


const sourceOf = (kind: string): TrackingRow["source"] => (kind === "ga" ? "Google Analytics" : kind === "ads" ? "Google Ads" : "Meta");

function trackingRows(qa: QaRunRecorder, funnelUrl: string) {
  const rows = new Map<string, TrackingRow>();
  const add = (event: string, source: TrackingRow["source"], step: number) => {
    const key = `${source}|${event}`;
    const row = rows.get(key) ?? { event, source, steps: [], count: 0, fired: "once" as const, sent: false as const };
    row.count++;
    if (!row.steps.includes(step)) row.steps.push(step);
    row.fired = row.count > 1 ? "more than once" : "once";
    rows.set(key, row);
  };
  for (const d of qa.dataLayer) if (!d.event.startsWith("gtm.")) add(d.event, "dataLayer", d.step);
  for (const b of qa.blocked) if (b.event && (b.kind === "ga" || b.kind === "ads" || b.kind === "meta")) add(b.event, sourceOf(b.kind), b.step);

  const funnelType = funnelTypeOf(funnelUrl);
  const expected = EXPECTED_EVENTS[funnelType]?.length ? EXPECTED_EVENTS[funnelType] : EXPECTED_EVENTS.default;
  const seenRows = [...rows.values()];
  const notVerified: string[] = [];
  for (const entry of expected) {
    // "ga: generate_lead" must be a GA hit; a plain "generate_lead" may be seen anywhere
    const { place, event } = parseExpected(entry);
    // Hits are recorded as "GA: generate_lead", "Meta: Lead", "Google Ads: <label>"
    const bare = (name: string) => name.replace(/^(GA|Meta|Google Ads):\s*/i, "").toLowerCase();
    const found = seenRows.some((r) => bare(r.event) === bare(event) && (!place || r.source === place));
    if (found) continue;
    if (qa.blocksTagManagers) notVerified.push(entry);
    else rows.set(`${place ?? "dataLayer"}|${event}`, { event, source: place ?? "dataLayer", steps: [], count: 0, fired: "not at all", sent: false });
  }
  return { funnelType, rows: [...rows.values()], notVerified, tagManagersBlocked: qa.blocksTagManagers };
}

export interface ReportInput {
  result: {
    startUrl: string;
    completed: boolean;
    failure: string | null;
    steps: { stepNumber: number; url: string; actionWarnings: string[]; problems?: { kind: string; target: string; text?: string; status: number | string | null; why: string }[] }[];
    consoleErrors: string[];
    pageErrors: string[];
    diagnostics: { outcome: string; reason: string | null; lastStep: number; failedRequests: string[]; funnelUrl: string };
  };
  qa: QaRunRecorder;
  guard: GuardResult | null;
  guardAsked: boolean;
  messages: MessageCheck | null;
}

export function buildQaReport({ result, qa, guard, guardAsked, messages }: ReportInput): QaReport {
  const d = result.diagnostics;
  const issues: QaIssue[] = [];
  // Submitted = the test contact details really reached the checked API
  const submitted = !!qa.identity && qa.identitySent && d.outcome !== "not_submitted";

  // Steps: PASS unless it's the step the run failed on
  const failedStep = result.completed || d.outcome === "not_submitted" || d.outcome === "stopped" ? null : d.lastStep;
  const steps = result.steps.map((s) => ({
    step: s.stepNumber,
    url: s.url,
    result: (s.stepNumber === failedStep ? "FAIL" : "PASS") as "PASS" | "FAIL",
    note: s.stepNumber === failedStep ? (result.failure ?? "failed") : s.actionWarnings.slice(0, 2).join("; "),
  }));

  // The run's own failure, with the code that explains it (issueCatalog.ts). A failure
  // the text alone doesn't pin down uses the walker's failure reason (diagnostics.ts).
  if (failedStep !== null && result.failure) {
    const classified = classifyFailure(result.failure);
    let code: IssueCode = classified?.code ?? "UNKNOWN_FAILURE";
    if ((code === "UNKNOWN_FAILURE" || code === "STEP_STUCK") && REASON_CODE[d.reason ?? ""]) code = REASON_CODE[d.reason ?? ""];
    const lastFailedRequest = [...d.failedRequests].reverse().find((r) => /^\d{3} /.test(r)) ?? null;
    // A failed run always counts, even when its cause is minor (e.g. the AI's reply was cut off)
    const severity = ISSUE_CATALOG[code].severity === "Info" ? "Warning" : ISSUE_CATALOG[code].severity;
    issues.push({
      fromRunFailure: true,
      ...issue(code, {
        step: failedStep,
        what: result.failure.slice(0, 400),
        subject: classified?.subject ?? "",
        severity,
        request: lastFailedRequest,
        response: lastFailedRequest ? lastFailedRequest.split(" ")[0] : null,
      }),
    });
  }

  // Leaks the browser stopped: contact details going somewhere test mode doesn't cover
  for (const l of qa.leaksPrevented) {
    issues.push(
      issue("LEAK_DETECTED", {
        step: l.step,
        what: `The page tried to send the test contact details to ${l.host}${l.path}. The tester stopped it.`,
        subject: `${l.host}${l.path}`,
        request: `${l.method} https://${l.host}${l.path}`,
        response: "stopped by the tester",
      })
    );
  }

  // A Stripe live SECRET key in the browser: anyone visiting the site can read it
  for (const k of qa.stripeLiveKeys) {
    issues.push(
      issue("STRIPE_SECRET_EXPOSED", {
        step: k.step || null,
        what:
          k.where === "response"
            ? `The site sent a Stripe live secret key (sk_live_...) to the browser in ${k.host}${k.path}.`
            : `The page sent a Stripe live secret key (sk_live_...) from the browser to ${k.host}${k.path}.`,
        subject: `${k.where} ${k.host}${k.path}`,
        request: `https://${k.host}${k.path}`,
        response: k.where === "response" ? "the key is in this response" : "the key is in this request",
      })
    );
  }

  // Server errors (4xx/5xx) and failed requests
  for (const r of d.failedRequests.slice(0, 10)) {
    const status = Number(r.split(" ")[0]);
    if (!Number.isFinite(status) || status < 400) continue;
    const request = r.split(" ").slice(1).join(" ").slice(0, 300);
    issues.push(
      issue(status >= 500 ? "HTTP_SERVER_ERROR" : "HTTP_CLIENT_ERROR", {
        what: r.slice(0, 300),
        subject: `${status} ${request}`,
        request,
        response: String(status),
      })
    );
  }

  // Page errors and console errors
  // A request the tester itself stopped (safe mode, tracking, CRM, payment, leaks) makes the
  // page's own script say "Failed to fetch" and the console say ERR_BLOCKED_BY_CLIENT/ERR_FAILED.
  // Those are caused by the test, not the site, so they are only noted (Info).
  const causedByTester = (err: string) => /Failed to fetch|ERR_BLOCKED_BY_CLIENT|net::ERR_FAILED|Load failed|NetworkError when attempting to fetch/i.test(err);
  for (const err of result.pageErrors.slice(0, 5)) {
    const text = err.slice(0, 300);
    issues.push(issue(causedByTester(err) ? "STOPPED_REQUEST_NOTICED" : "JS_ERROR", { what: text, subject: text.split("\n")[0] }));
  }
  for (const err of result.consoleErrors.slice(0, 5)) {
    const text = err.slice(0, 300);
    issues.push(issue(causedByTester(err) ? "STOPPED_REQUEST_NOTICED" : "CONSOLE_ERROR", { what: text, subject: text }));
  }

  const pagePath = (url: string) => {
    try {
      return new URL(url).pathname;
    } catch {
      return url;
    }
  };
  // Pictures that don't load and broken links on the quote form's steps (each shown once,
  // on the first step it appears on, with a picture marking it: see the step-by-step view)
  for (const s of result.steps) {
    for (const p of s.problems ?? []) {
      if (p.kind !== "image" && p.kind !== "link") continue;
      const what =
        p.kind === "image"
          ? `Step ${s.stepNumber} (page ${pagePath(s.url)}): the picture ${p.target} doesn't load. ${p.why}`
          : `Step ${s.stepNumber} (page ${pagePath(s.url)}): the link${p.text ? ` "${p.text}"` : ""} goes to ${p.target}. ${p.why}`;
      issues.push(
        issue(p.kind === "image" ? "FORM_BROKEN_IMAGE" : "FORM_BROKEN_LINK", {
          step: s.stepNumber,
          what,
          subject: p.target,
          request: `GET ${p.target}`,
          response: p.status !== null ? String(p.status) : "no answer",
        })
      );
    }
  }

  // Email checks
  if (messages?.checked) {
    for (const line of messages.lines) {
      if (line.result === "FAIL") {
        issues.push(
          issue(line.code, {
            what: `${line.check}: ${line.detail}`,
            subject: line.check.replace(/\(".*"\)/, ""),
            severity: line.severity,
            request: `GET /api/qa/messages?run=${qa.identity?.runId ?? ""}`,
          })
        );
      }
    }
  } else if (submitted && messages && !messages.checked) {
    issues.push(issue("EMAILS_NOT_CHECKED", { what: messages.reason ?? "unknown" }));
  }

  // Tracking
  const tracking = trackingRows(qa, d.funnelUrl || result.startUrl);
  for (const row of tracking.rows.filter((r) => r.fired === "not at all")) {
    issues.push(issue("TRACKING_EVENT_MISSING", { what: `"${row.event}" (${row.source}) never fired`, subject: `${row.source}|${row.event}` }));
  }

  // The same issue (same code and details) more than once, e.g. a script error on every
  // click: listed once, with how many times it was seen
  const grouped: QaIssue[] = [];
  for (const i of issues) {
    const same = grouped.find((g) => g.code === i.code && g.subject === i.subject && g.subject !== "");
    if (same) same.times = (same.times ?? 1) + 1;
    else grouped.push(i);
  }
  for (const g of grouped) if (g.times && g.times > 1) g.what = `${g.what} (seen ${g.times} times)`;
  issues.length = 0;
  issues.push(...grouped);

  // Submit and payment
  const submit = submitted
    ? { status: "TESTED" as const, reason: null }
    : {
        status: "NOT TESTED" as const,
        reason: guardAsked
          ? `safety guard refused the live submit: ${(guard?.reasons ?? []).join("; ") || "unknown"}`
          : "safe mode (WBT_ALLOW_LIVE_SUBMIT is not true): the run stopped before the contact details were sent",
      };
  const payment = {
    status: "NOT TESTED" as const,
    reason: "payment requests are blocked until Stripe test mode is confirmed on staging (and finance sandboxes, if any)",
  };

  const counted = issues.filter((i) => i.severity === "Critical" || i.severity === "Warning");
  let verdict: string;
  let verdictOk = false;
  const critical = counted.filter((i) => i.severity === "Critical").length;
  if (counted.length)
    verdict = `${counted.length} issue${counted.length === 1 ? "" : "s"} found ${critical ? `❌ (${critical} critical)` : "⚠️"}`;
  else if (submit.status === "NOT TESTED") verdict = "Stopped before submit (safe mode): submit and payment NOT TESTED";
  else if (result.completed) verdict = "⚠️ Passed up to payment: payment NOT TESTED";
  else verdict = "⚠️ Run did not finish: see the steps";
  // "ALL GOOD ✅" needs everything tested, payment included - not possible until payment testing is on.
  if (!counted.length && submit.status === "TESTED" && result.completed && (payment.status as string) === "TESTED") {
    verdict = "ALL GOOD ✅";
    verdictOk = true;
  }

  const countKind = (...kinds: string[]) => qa.blocked.filter((b) => kinds.includes(b.kind)).length;
  return {
    mode: qa.identity ? "qa-submit" : "safe",
    environment: qa.environment,
    runId: qa.identity?.runId ?? null,
    identityUsed: !!qa.identity,
    guard: guardAsked ? { asked: true, ok: !!guard?.ok, reasons: guard?.reasons ?? [] } : null,
    steps,
    submit,
    payment,
    messages,
    tracking,
    blocked: {
      crm: countKind("crm"),
      finance: countKind("finance"),
      tracking: countKind("ga", "ads", "meta", "gtm", "meta-script"),
      postcodeAnswers: qa.postcodeAnswers.length,
      leaksPrevented: qa.leaksPrevented.length,
    },
    issues,
    verdict,
    verdictOk,
  };
}
