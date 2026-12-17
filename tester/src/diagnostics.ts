/**
 * What makes a run reliable and its failures explainable: waiting for the page to
 * settle, tapping/clicking per device, moving overlays out of the way, and the
 * record of retries, blockers and errors that becomes the failure reason.
 */
import type { BrowserContext, Frame, Locator, Page } from "playwright";

export type FailureReason =
  | "OTP_LIMIT"
  | "OVERLAY_BLOCKED"
  | "ELEMENT_NOT_FOUND/HIDDEN"
  | "TIMEOUT"
  | "BOT_BLOCK"
  | "NAVIGATION_ERROR"
  | "OTHER";

// passed: thank-you page reached first time. flaky: reached, but only after a retry.
// not_submitted: safe mode stopped before the contact details were sent.
export type RunOutcome = "passed" | "flaky" | "failed" | "not_submitted" | "stopped";

export interface RunDiagnostics {
  device: "desktop" | "mobile";
  funnelUrl: string;
  outcome: RunOutcome;
  reason: FailureReason | null;
  lastStep: number;
  lastStepUrl: string | null;
  failingScreenshot: string | null;
  trace: string | null;
  failedRequests: string[];
  otpNumber: string | null;
  otpSends: number;
  twilioErrorCode: number | null;
  retries: { step: number; what: string; why: string }[];
  overlays: { step: number; target: string; blocker: string; dismissed: string | null }[];
  // The answers picked, in order; the second device is asked to pick the same ones
  answerPath: string[];
  // Whether this run really took the path it was asked to follow (null: first device)
  sameAnswersAsOtherDevice: boolean | null;
  // Safe mode: requests carrying the test contact details that were stopped
  blockedSubmits: number;
}

export const SAFE_STOP = "Stopped by safe mode";
export const MAX_STEP_RETRIES = 2;

// ---------------------------------------------------------------------------
// Tap on touch devices, click everywhere else
// ---------------------------------------------------------------------------
const touchContexts = new WeakSet<BrowserContext>();
export const markTouch = (context: BrowserContext) => touchContexts.add(context);
export const isTouch = (page: Page) => touchContexts.has(page.context());

export async function press(target: Locator, options: { timeout?: number; force?: boolean } = {}): Promise<void> {
  if (isTouch(target.page())) await target.tap(options);
  else await target.click(options);
}

/** Tick a checkbox or radio the way the device does it. Throws when it didn't tick. */
export async function pressCheckbox(frame: Frame, selector: string, timeout: number): Promise<void> {
  if (!isTouch(frame.page())) {
    await frame.check(selector, { timeout });
    return;
  }
  const box = frame.locator(selector).first();
  if (await box.isChecked({ timeout })) return;
  await box.tap({ timeout });
  if (!(await box.isChecked({ timeout }))) throw new Error("Tapping the checkbox did not change its state");
}

// ---------------------------------------------------------------------------
// Waiting
// ---------------------------------------------------------------------------
// Raw strings, not functions: tsx wraps inner functions in a "__name(...)" helper
// that doesn't exist inside the page
const quietScript = (quietMs: number, maxMs: number) => `
new Promise(function (resolve) {
  var quiet = setTimeout(done, ${quietMs});
  var cap = setTimeout(done, ${maxMs});
  var observer = new MutationObserver(function () { clearTimeout(quiet); quiet = setTimeout(done, ${quietMs}); });
  function done() { clearTimeout(quiet); clearTimeout(cap); observer.disconnect(); resolve(true); }
  observer.observe(document, { childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ["class", "disabled", "hidden", "aria-hidden", "aria-disabled"] });
})`;

/**
 * Wait until the page has stopped changing for quietMs, at most maxMs - instead of
 * sleeping a fixed time. Covers embedded quote forms too, and a page change halfway.
 */
export async function settled(page: Page, quietMs: number, maxMs = quietMs + 2000): Promise<void> {
  const script = quietScript(quietMs, maxMs);
  const bounded = (frame: Frame) =>
    Promise.race([
      frame.evaluate(script).then(() => true, () => false),
      // A frozen frame must not hold up the walk
      new Promise<boolean>((r) => setTimeout(() => r(true), maxMs + 500)),
    ]);
  const [main, ...others] = page.frames();
  const results = await Promise.all([main, ...others.slice(0, 6)].map(bounded));
  // The page navigated away while waiting: wait for the new one
  if (!results[0] && !page.isClosed()) {
    await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => {});
    await bounded(page.mainFrame());
  }
}

const CENTER_SCRIPT = new Function("el", `el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });`) as (
  el: Element
) => void;

/** Bring the target to the middle of the screen, clear of sticky headers and footers. */
export async function bringIntoView(target: Locator): Promise<void> {
  await target.evaluate(CENTER_SCRIPT, undefined, { timeout: 1500 }).catch(() => {});
}

// ---------------------------------------------------------------------------
// Overlays
// ---------------------------------------------------------------------------
/** The element named in Playwright's "... intercepts pointer events" error, or null. */
export function blockerFromError(error: unknown): string | null {
  const line = String(error)
    .split("\n")
    .reverse()
    .find((l) => l.includes("intercepts pointer events"));
  if (!line) return null;
  // "<p>..</p> from <div id="cookie">..</div> subtree intercepts": the outer one says more
  const tags = line.match(/<[a-z][^>]*>/gi) ?? [];
  return (tags[tags.length - 1] ?? "an unknown element").slice(0, 160);
}

// Finds what covers the target and presses its accept / close button. Links that lead
// away are never pressed, and a pop-up with a form in it is only ever closed.
const DISMISS_COMMON = `
  var CLOSE = /^(close|no,? thanks?( you)?|not now|maybe later|dismiss|got it|ok(ay)?|\\u00d7|x|\\u2715|\\u2716)$/i;
  var ACCEPT = /^(accept|allow|agree|i agree|i accept|got it|ok(ay)?|continue|understood|reject|decline|deny|necessary only|only necessary)( (all|and close|cookies|all cookies|optional cookies|& close|selection))*$/i;
  var shown = function (n) { var r = n.getBoundingClientRect(); var s = getComputedStyle(n); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
  var nameOf = function (n) { return ((n.innerText || n.value || "").trim() || n.getAttribute("aria-label") || n.getAttribute("title") || "").trim().replace(/\\s+/g, " "); };
  var dismiss = function (root) {
    var about = ((root.id || "") + " " + (typeof root.className === "string" ? root.className : "") + " " + (root.innerText || "")).slice(0, 3000);
    var cookie = /cookie|consent|gdpr/i.test(about);
    var buttons = Array.prototype.slice.call(root.querySelectorAll("button, a, [role=button], input[type=button], [aria-label], [class*=close i]")).filter(shown);
    var safe = buttons.filter(function (b) {
      var href = b.tagName === "A" ? b.getAttribute("href") || "" : "";
      return !href || href.charAt(0) === "#" || /^javascript:/i.test(href);
    });
    var hit = (cookie && safe.find(function (b) { return ACCEPT.test(nameOf(b)); })) ||
      safe.find(function (b) { return CLOSE.test(nameOf(b)) || /^close\\b/i.test(b.getAttribute("aria-label") || "") || /(^|[-_\\s])close([-_\\s]|$)/i.test(typeof b.className === "string" ? b.className : ""); });
    if (!hit) return null;
    var label = nameOf(hit) || "close";
    hit.click();
    return label.slice(0, 40);
  };
`;
const DISMISS_BLOCKER_SCRIPT = new Function(
  "el",
  `${DISMISS_COMMON}
  var r = el.getBoundingClientRect();
  var hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  if (!hit || hit === el || el.contains(hit) || hit.contains(el)) return null;
  var root = hit;
  for (var n = hit; n && n !== document.body && n !== document.documentElement && !n.contains(el); n = n.parentElement) {
    var p = getComputedStyle(n).position;
    if (p === "fixed" || p === "absolute" || p === "sticky" || n.getAttribute("role") === "dialog") root = n;
  }
  var label = dismiss(root);
  // A bare backdrop: its dialog sits next to it
  if (!label && root.parentElement) {
    var near = Array.prototype.slice.call(root.parentElement.children).filter(function (c) {
      return c !== root && !c.contains(el) && shown(c) && /fixed|absolute/.test(getComputedStyle(c).position);
    });
    for (var i = 0; i < near.length && !label; i++) label = dismiss(near[i]);
  }
  return label;`
) as (el: Element) => string | null;
// A cookie banner anywhere on the page or in its own frame
const DISMISS_COOKIE_SCRIPT = `(function () {
  ${DISMISS_COMMON}
  var all = Array.prototype.slice.call(document.querySelectorAll("[id*=cookie i], [class*=cookie i], [id*=consent i], [class*=consent i], [role=dialog]"));
  if (window !== window.top && /cookie|consent/i.test(location.href + " " + (document.body ? document.body.innerText.slice(0, 2000) : ""))) all.push(document.body);
  for (var i = 0; i < all.length; i++) {
    if (!shown(all[i]) || !/cookie|consent/i.test((all[i].innerText || "") + " " + all[i].id)) continue;
    var label = dismiss(all[i]);
    if (label) return label;
  }
  return null;
})()`;

/** Close whatever covers the target. Returns the button pressed, or null. */
export async function dismissOverlay(page: Page, target: Locator): Promise<string | null> {
  const direct = await target.evaluate(DISMISS_BLOCKER_SCRIPT, undefined, { timeout: 2000 }).catch(() => null);
  let label = direct;
  for (const frame of label ? [] : page.frames().slice(0, 10)) {
    label = (await Promise.race([
      frame.evaluate(DISMISS_COOKIE_SCRIPT).catch(() => null),
      new Promise((r) => setTimeout(() => r(null), 2000)),
    ])) as string | null;
    if (label) break;
  }
  if (label) await settled(page, 300, 2000);
  return label;
}

// ---------------------------------------------------------------------------
// Twilio errors, as they show up in a site's own answers
// ---------------------------------------------------------------------------
// 60203 max send attempts, 60212 too many requests to one number, 14107 / 20429 rate limits
const RATE_LIMIT_CODES = [60203, 60212, 14107, 20429];

/** The Twilio error in a site's answer ("429 POST https://... -> body"), if there is one. */
export function twilioErrorIn(answer: string, isSendRequest: boolean): { code: number | null; rateLimit: boolean } | null {
  const body = answer.slice(answer.indexOf(" -> ") + 4);
  const named = body.match(/(?:code|errorCode|error_code|error)["'\s]*[:=#]?["'\s]*([1-6]\d{4})\b|twilio\.com\/docs\/(?:api\/)?errors\/(\d{5})/i);
  const code = named ? Number(named[1] ?? named[2]) : /max(imum)? send attempts/i.test(body) ? 60203 : null;
  if (code) return { code, rateLimit: RATE_LIMIT_CODES.includes(code) };
  if (isSendRequest && (/^429 /.test(answer) || /too many (requests|attempts)/i.test(body))) return { code: null, rateLimit: true };
  return null;
}

// ---------------------------------------------------------------------------
// The reason for a failure
// ---------------------------------------------------------------------------
// A human check that is really on screen; the small "protected by reCAPTCHA" badge isn't one
export const HUMAN_CHECK_VISIBLE_SCRIPT = `(function () {
  var all = document.querySelectorAll('iframe[src*="challenges.cloudflare.com"], iframe[src*="recaptcha"], iframe[src*="hcaptcha"]');
  for (var i = 0; i < all.length; i++) {
    var r = all[i].getBoundingClientRect();
    if (!all[i].closest(".grecaptcha-badge") && r.width >= 200 && r.height >= 60) return true;
  }
  return /verify (that )?you are (a )?human|clickcease/i.test(location.href + " " + document.title + " " + (document.body ? document.body.innerText.slice(0, 3000) : ""));
})()`;

export function classifyFailure(
  failure: string | null,
  // rateLimited: Twilio refused the number the run ended on. missingElement: the last
  // step's target wasn't on the page, or was hidden.
  seen: { rateLimited: boolean; unresolvedOverlay: boolean; humanCheck: boolean; missingElement: boolean }
): FailureReason | null {
  if (!failure) return null;
  if (/^OTP limit/i.test(failure) || seen.rateLimited) return "OTP_LIMIT";
  if (/^Blocked by the site's firewall|captcha|clickcease|verify (that )?you are (a )?human/i.test(failure) || seen.humanCheck) return "BOT_BLOCK";
  if (/^(Site not reachable|Site security certificate|Funnel page not found|Navigated off)|net::ERR_/i.test(failure)) return "NAVIGATION_ERROR";
  if (seen.unresolvedOverlay || /intercepts pointer events/i.test(failure)) return "OVERLAY_BLOCKED";
  if (seen.missingElement || /selector not found|not visible|element is hidden|Every action failed/i.test(failure)) return "ELEMENT_NOT_FOUND/HIDDEN";
  if (/timeout|timed out|too slow|never finished loading|loading screen|never moved on|no code arrived/i.test(failure)) return "TIMEOUT";
  return "OTHER";
}

/** Collects what happened during one walk. */
export class RunRecorder {
  step = 0;
  // Retries on the page the walk is on now. Counted per page, not per loop round, so a
  // page that never moves on gets two retries in all
  private used = 0;
  retries: RunDiagnostics["retries"] = [];
  overlays: RunDiagnostics["overlays"] = [];
  failedRequests: string[] = [];

  constructor(private readonly log: (msg: string) => void) {}

  newPage() {
    this.used = 0;
  }

  retriesLeft(): boolean {
    return this.used < MAX_STEP_RETRIES;
  }

  retry(what: string, why: string) {
    this.retries.push({ step: this.step, what, why: why.split("\n")[0].slice(0, 200) });
    this.used++;
    this.log(`step ${this.step} - RETRY ${this.used}/${MAX_STEP_RETRIES}: ${what} (${why.split("\n")[0].slice(0, 160)})`);
  }

  /** Forget this step's retries: the AI asked for a button that never existed, so they say nothing about the website. */
  dropRetries() {
    this.retries = this.retries.filter((r) => r.step !== this.step);
  }

  overlay(target: string, blocker: string, dismissed: string | null) {
    this.overlays.push({ step: this.step, target, blocker, dismissed });
    this.log(`step ${this.step} - "${target}" was covered by ${blocker}${dismissed ? ` - closed it with "${dismissed}"` : " - nothing on it could be closed"}`);
  }

  failedRequest(line: string) {
    if (this.failedRequests.length < 100) this.failedRequests.push(line.slice(0, 300));
  }

  overlayUnresolvedAt(step: number): boolean {
    return this.overlays.some((o) => o.step === step && !o.dismissed);
  }
}
