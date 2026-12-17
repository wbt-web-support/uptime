/**
 * Quote form test cases: one plain row per thing a QA engineer would check on a quote
 * form, with PASS / FAIL / NOT CHECKED and the reason when not checked.
 *
 * Two of them are active checks, run only in safe mode at the contact-details step
 * (where safe mode stops anyway), while EVERY request other than GET/HEAD is blocked,
 * so nothing can be sent and no lead can be created:
 *  - validation: press the forward button with empty fields, then with a wrong email
 *    and a too-short phone number ("123", never a real number), and see that the form
 *    shows an error or does not move on;
 *  - Back keeps the data: press Back and check the previous answer is still selected.
 *
 * The rest are read from the walk's own result (buildFormCases, pure).
 */
import type { Frame, Page } from "playwright";
import type { IssueCode } from "./issueCatalog";

export type CaseResult = "PASS" | "FAIL" | "NOT CHECKED";

export interface FormCase {
  /** Short name, e.g. "Validation: empty required fields" */
  test: string;
  /** What was done, in plain words */
  steps: string;
  expected: string;
  actual: string;
  result: CaseResult;
  /** What explains a FAIL (issueCatalog.ts) */
  code?: IssueCode;
}

/** Could this request be the form being sent? Not analytics, ads, error loggers or chat widgets. */
export function looksLikeFormSend(url: URL, siteHost: string): boolean {
  const bare = (h: string) => h.toLowerCase().replace(/^www\./, "");
  if (/analytics|googletagmanager|doubleclick|facebook|clarity|hotjar|sentry|bugsnag|intercom|tawk|crisp|segment|mixpanel|statsig|newrelic|nr-data/i.test(url.hostname)) return false;
  if (/\/(collect|beacon|pixel|track|events?|log|telemetry)\b/i.test(url.pathname)) return false;
  if (bare(url.hostname) === bare(siteHost)) return true;
  return /save|submit|lead|quote|enquir|inquir|contact|customer|booking|survey|send/i.test(url.pathname);
}

/** Lets a check block every request that could send something (see the walker's route). */
export interface ProbeBlock {
  blockAll: boolean;
  /** Requests the page tried to send while blocked */
  attempts: number;
}

interface FillAction {
  type: string;
  selector: string;
  value?: string;
  frame?: number;
}

const ERROR_SCRIPT = String.raw`(function () {
  function visible(el) {
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    var s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05;
  }
  var invalid = 0;
  var fields = document.querySelectorAll("input, select, textarea");
  for (var i = 0; i < fields.length; i++) {
    var f = fields[i];
    if (!visible(f)) continue;
    if (f.getAttribute("aria-invalid") === "true" || (f.matches && f.matches(":invalid"))) invalid++;
  }
  var msgs = [];
  var nodes = document.querySelectorAll("[role=alert], .error, .errors, .invalid-feedback, .field-error, .error-message, .help-block, .text-danger, .swal2-popup, .swal-modal, [class*=toast], [class*=error], [class*=invalid]");
  for (var j = 0; j < nodes.length && msgs.length < 3; j++) {
    var n = nodes[j];
    if (!visible(n)) continue;
    var t = (n.innerText || "").replace(/\s+/g, " ").trim();
    if (t && t.length < 160 && msgs.indexOf(t) === -1) msgs.push(t);
  }
  var bubble = "";
  for (var k = 0; k < fields.length && !bubble; k++) if (fields[k].validationMessage && visible(fields[k])) bubble = fields[k].validationMessage;
  return { invalid: invalid, messages: msgs, bubble: bubble };
})()`;

interface ErrorState {
  invalid: number;
  messages: string[];
  bubble: string;
}

function frameOf(page: Page, index: number | undefined): Frame | null {
  if (!index) return page.mainFrame();
  return page.frames()[index] ?? null;
}

async function setValue(page: Page, a: FillAction, value: string): Promise<void> {
  const frame = frameOf(page, a.frame);
  if (!frame) throw new Error("frame gone");
  await frame.locator(a.selector).first().fill(value, { timeout: 5000 });
}

async function tryForward(page: Page, click: FillAction, block: ProbeBlock): Promise<{ moved: boolean; sent: number; errors: ErrorState }> {
  const before = page.url();
  const sentBefore = block.attempts;
  const frame = frameOf(page, click.frame);
  if (!frame) throw new Error("frame gone");
  // A pop-up (alert) is a message too. The walker closes it; here it is only read.
  const popups: string[] = [];
  const onDialog = (d: { message(): string }) => popups.push(d.message().replace(/\s+/g, " ").trim().slice(0, 160));
  page.on("dialog", onDialog);
  try {
    await frame.locator(click.selector).first().click({ timeout: 5000 });
    await page.waitForTimeout(1500);
  } finally {
    page.off("dialog", onDialog);
  }
  const errors = ((await page.evaluate(ERROR_SCRIPT).catch(() => null)) as ErrorState | null) ?? { invalid: 0, messages: [], bubble: "" };
  errors.messages.unshift(...popups.filter(Boolean));
  const fieldStillThere = await (frameOf(page, click.frame) ?? page.mainFrame())
    .locator(click.selector)
    .first()
    .isVisible()
    .catch(() => false);
  return { moved: page.url() !== before || !fieldStillThere, sent: block.attempts - sentBefore, errors };
}

const shown = (e: ErrorState) =>
  e.messages.length ? `It showed: "${e.messages.join('", "')}"` : e.bubble ? `The browser said: "${e.bubble}"` : e.invalid ? `${e.invalid} field${e.invalid === 1 ? " was" : "s were"} marked as wrong` : "";

/** One case from what happened after pressing forward with bad data. */
function judge(test: string, steps: string, r: { moved: boolean; sent: number; errors: ErrorState }): FormCase {
  const expected = "The form shows an error and does not move on or send anything";
  const code: IssueCode = "FORM_VALIDATION_MISSING";
  const said = shown(r.errors);
  if (r.sent > 0) {
    return { test, steps, expected, actual: `The form tried to send it anyway (${r.sent} request${r.sent === 1 ? "" : "s"}, stopped by the tester)${said ? `. ${said}` : ""}`, result: "FAIL", code };
  }
  if (r.moved) return { test, steps, expected, actual: `The form moved on without an error${said ? `. ${said}` : ""}`, result: "FAIL", code };
  if (said) return { test, steps, expected, actual: `It stayed on the step. ${said}`, result: "PASS" };
  return { test, steps, expected, actual: "It stayed on the step and sent nothing, but showed no message saying what is wrong", result: "FAIL", code };
}

/**
 * Validation, at the contact-details step in safe mode. `actions` is the AI's plan for
 * this step (fills, then the forward click). Everything is blocked while it runs; the
 * caller fills the fields in properly afterwards.
 */
export async function probeValidation(page: Page, actions: FillAction[], block: ProbeBlock): Promise<FormCase[]> {
  const fills = actions.filter((a) => a.type === "fill");
  const click = [...actions].reverse().find((a) => a.type === "click");
  const name = (t: string) => `Validation: ${t}`;
  if (!click || fills.length === 0) {
    const why = !click ? "the contact step's forward button wasn't found" : "the contact step has no text fields";
    return [{ test: name("empty and wrong details"), steps: "-", expected: "-", actual: why, result: "NOT CHECKED" }];
  }
  const email = fills.find((a) => /mail/i.test(a.selector) || (a.value ?? "").includes("@"));
  const phone = fills.find((a) => /phone|mobile|tel/i.test(a.selector));
  const out: FormCase[] = [];
  block.blockAll = true;
  try {
    const startUrl = page.url();
    for (const a of fills) await setValue(page, a, "").catch(() => {});
    out.push(judge(name("empty required fields"), "Left every contact field empty, pressed the forward button", await tryForward(page, click, block)));
    if (page.url() !== startUrl) return out; // it moved on: the next check would start in the wrong place

    if (email || phone) {
      if (email) await setValue(page, email, "not-an-email").catch(() => {});
      if (phone) await setValue(page, phone, "123").catch(() => {});
      for (const a of fills) if (a !== email && a !== phone) await setValue(page, a, "QA Test").catch(() => {});
      const what = [email ? 'email "not-an-email"' : "", phone ? 'phone "123"' : ""].filter(Boolean).join(" and ");
      out.push(judge(name("wrong email or phone"), `Filled in ${what}, other fields "QA Test", pressed the forward button`, await tryForward(page, click, block)));
    } else {
      out.push({ test: name("wrong email or phone"), steps: "-", expected: "-", actual: "no email or phone field was found on the contact step", result: "NOT CHECKED" });
    }
  } catch (err) {
    out.push({ test: name("empty and wrong details"), steps: "-", expected: "-", actual: `the check couldn't run: ${String(err instanceof Error ? err.message : err).slice(0, 120)}`, result: "NOT CHECKED" });
  } finally {
    block.blockAll = false;
  }
  return out;
}

/** What was entered on the step before the contact details. */
export interface PreviousEntry {
  /** An answer picked from options, by its text */
  answer?: string;
  /** A field typed into, e.g. the postcode */
  fill?: { selector: string; value: string };
}

// What became of the answer after Back: "kept", "lost", "unclear" (shown, but the page
// doesn't say what is selected) or "absent" (not on this page)
const ANSWER_SCRIPT = String.raw`(function (answer) {
  var norm = function (t) { return (t || "").toLowerCase().replace(/\s+/g, " ").trim(); };
  var want = norm(answer);
  function visible(el) { var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden"; }
  var inputs = document.querySelectorAll("input[type=radio], input[type=checkbox]");
  var state = "";
  for (var i = 0; i < inputs.length; i++) {
    var lab = (inputs[i].labels && inputs[i].labels[0]) || inputs[i].closest("label") || inputs[i].parentElement;
    if (!lab || (norm(lab.innerText) !== want && norm(inputs[i].value) !== want)) continue;
    if (!visible(lab)) continue;
    if (inputs[i].checked) return "kept";
    state = "lost";
  }
  if (state) return state;
  var sels = document.querySelectorAll("select");
  for (var j = 0; j < sels.length; j++) {
    if (!visible(sels[j])) continue;
    for (var o = 0; o < sels[j].options.length; o++) if (norm(sels[j].options[o].text) === want) return sels[j].selectedIndex === o ? "kept" : "lost";
  }
  var all = document.querySelectorAll("body *");
  for (var k = 0; k < all.length; k++) {
    if (norm(all[k].innerText) !== want || !visible(all[k])) continue;
    for (var n = all[k], up = 0; n && n !== document.body && up < 4; n = n.parentElement, up++) {
      var cls = typeof n.className === "string" ? n.className : "";
      if (/(^|[\s_-])(active|selected|checked)([\s_-]|$)/i.test(cls) || /^true$/.test(n.getAttribute("aria-checked") || n.getAttribute("aria-pressed") || n.getAttribute("aria-selected") || "")) return "kept";
    }
    state = "unclear";
  }
  return state || "absent";
})`;

/** The visible Back button: a real button or link, or any element whose whole text is "Back". */
async function findBack(page: Page) {
  const word = /^[\s‹<←«]*(back|previous|prev|go back)\s*$/i;
  for (const found of [page.getByRole("button", { name: word }), page.getByRole("link", { name: word }), page.getByText(word), page.locator('input[type="button"][value*="back" i]')]) {
    for (const el of (await found.all()).slice(0, 8)) if (await el.isVisible().catch(() => false)) return el;
  }
  return null;
}

/**
 * Back keeps the data: press Back once and check what was entered on the step before is
 * still there. Run after the safe stop (the end of the walk), with every request that
 * could send something blocked. FAILs only when the page clearly shows it was lost.
 */
export async function probeBack(page: Page, previous: PreviousEntry, block: ProbeBlock): Promise<FormCase> {
  const test = "Back keeps the answers";
  const expected = "After pressing Back, what was entered on the step before is still there";
  const skip = (actual: string): FormCase => ({ test, steps: "-", expected, actual, result: "NOT CHECKED" });
  const { answer, fill } = previous;
  if (!answer && !fill) return skip("the step before had no answer to look for");
  block.blockAll = true;
  try {
    const button = await findBack(page);
    if (!button) return skip("the form has no Back button on its last step");
    // An animated button, or one under a chat bubble, never gets "ready" for a normal click
    await button.click({ timeout: 3000 }).catch(() => button.evaluate((el) => (el as HTMLElement).click()));
    await page.waitForTimeout(1500);
    const what = fill ? fill.value : answer!;
    const steps = `Pressed Back on the contact step, looked for "${what}"`;
    let state: string;
    if (fill) {
      const field = page.locator(fill.selector).first();
      const squash = (v: string) => v.replace(/\s+/g, "").toLowerCase();
      state = !(await field.isVisible().catch(() => false)) ? "absent" : squash(await field.inputValue().catch(() => "")) === squash(fill.value) ? "kept" : "lost";
    } else {
      state = (await page.evaluate(`${ANSWER_SCRIPT}(${JSON.stringify(answer)})`).catch(() => "absent")) as string;
    }
    if (state === "kept") return { test, steps, expected, actual: `"${what}" is still there`, result: "PASS" };
    if (state === "lost") return { test, steps, expected, actual: `"${what}" is gone: the visitor has to enter it again`, result: "FAIL", code: "FORM_BACK_LOSES_DATA" };
    if (state === "unclear") return skip(`Back opened the earlier step, but the page doesn't show which answer is selected ("${what}"): look at it yourself`);
    return skip(`Back opened a page without "${what}", so it couldn't be compared`);
  } catch (err) {
    return skip(`the check couldn't run: ${String(err instanceof Error ? err.message : err).slice(0, 120)}`);
  } finally {
    block.blockAll = false;
  }
}

// ---------------------------------------------------------------------------
// The rest, from the walk's result
// ---------------------------------------------------------------------------
export interface WalkForCases {
  completed: boolean;
  failure: string | null;
  outcome: string;
  steps: { stepNumber: number; actionWarnings: string[] }[];
  finalActions: { label: string; error: string | null }[];
  apiCalls: string[];
  /** Live submit allowed for this run */
  live: boolean;
  /** In safe mode: why it stayed safe */
  whyNotLive?: string | null;
  /** QA inbox check, when it ran */
  emails?: { checked: boolean; count: number; note?: string } | null;
  /** The active checks run during the walk */
  probes: FormCase[];
}

/** POSTs that look like the form being sent, by URL (the walker logs "200 POST url -> body"). */
export function submitPosts(apiCalls: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const c of apiCalls) {
    const m = c.match(/^(\d{3}) POST (\S+)/);
    if (!m || Number(m[1]) >= 400) continue;
    const url = m[2].split("?")[0];
    if (!/save|submit|lead|quote|enquir|contact|customer|booking/i.test(url)) continue;
    counts.set(url, (counts.get(url) ?? 0) + 1);
  }
  return counts;
}

/** Pure: every case for one walk, in the order a person would read them. */
export function buildFormCases(w: WalkForCases): FormCase[] {
  const out: FormCase[] = [];
  const reached = w.steps.length;
  const stuck = w.steps.filter((s) => s.actionWarnings.some((x) => /not visible|timed? ?out|failed/i.test(x) && !/selector not found|isn't on the page/i.test(x)));
  const safe = w.outcome === "not_submitted";
  const reason = w.whyNotLive || "safe mode: the contact details are never sent";
  // The other checks that need a submit point to it instead of repeating the long reason
  const needsSubmit = 'Needs a real test submit first (see "Submit sends the quote")';

  out.push({
    test: "Every step opens and Next works",
    steps: `Answered each question and pressed the forward button, ${reached} step${reached === 1 ? "" : "s"}`,
    expected: "Each step leads to the next one",
    actual: w.completed || safe ? `All ${reached} steps worked` : `Stopped at step ${reached}: ${(w.failure ?? "unknown").slice(0, 200)}`,
    result: w.completed || safe ? "PASS" : "FAIL",
  });
  if (stuck.length && (w.completed || safe)) {
    out.push({
      test: "Buttons answered first time",
      steps: "Watched for buttons or fields the tester had to try again",
      expected: "Every button and field works on the first try",
      actual: `Needed another try on step ${stuck.map((s) => s.stepNumber).join(", ")}`,
      result: "FAIL",
    });
  }
  out.push(...w.probes);
  out.push(
    safe
      ? { test: "Submit sends the quote", steps: "-", expected: "The form is sent and the thank-you or results page opens", actual: reason, result: "NOT CHECKED" }
      : {
          test: "Submit sends the quote",
          steps: "Filled in the test contact details and pressed the final button",
          expected: "The form is sent and the thank-you or results page opens",
          actual: w.completed ? "Sent; the end page opened" : "Not reached: the test stopped before the end (see \"Every step opens and Next works\")",
          result: w.completed ? "PASS" : "NOT CHECKED",
        }
  );
  if (!w.live || !w.completed) {
    out.push({ test: "No double submit", steps: "-", expected: "One click sends the form once", actual: w.live ? "the form was not sent" : needsSubmit, result: "NOT CHECKED" });
  } else {
    const twice = [...submitPosts(w.apiCalls)].filter(([, n]) => n > 1);
    out.push({
      test: "No double submit",
      steps: "Counted the requests that sent the form",
      expected: "The form is sent once",
      actual: twice.length ? `Sent more than once: ${twice.map(([u, n]) => `${new URL(u).pathname} ×${n}`).join(", ")}` : "Sent once",
      result: twice.length ? "FAIL" : "PASS",
      ...(twice.length ? { code: "FORM_DOUBLE_SUBMIT" as const } : {}),
    });
  }
  if (w.completed && w.finalActions.length) {
    const broken = w.finalActions.filter((a) => a.error);
    out.push({
      test: "Results page buttons",
      steps: `Pressed each button on the results page: ${w.finalActions.map((a) => a.label).join(", ")}`,
      expected: "Each button works",
      actual: broken.length ? `Not working: ${broken.map((a) => `${a.label} (${(a.error ?? "").slice(0, 80)})`).join("; ")}` : "All worked",
      result: broken.length ? "FAIL" : "PASS",
    });
  } else {
    out.push({ test: "Results page buttons", steps: "-", expected: "Each button works", actual: safe ? needsSubmit : "the results page was not reached", result: "NOT CHECKED" });
  }
  if (w.emails?.checked) {
    out.push({
      test: "Emails sent",
      steps: "Looked in the QA inbox for the emails this test caused",
      expected: "The customer and admin emails arrive",
      actual: w.emails.count ? `${w.emails.count} email${w.emails.count === 1 ? "" : "s"} arrived` : w.emails.note ?? "no email arrived",
      result: w.emails.count ? "PASS" : "FAIL",
    });
  } else {
    out.push({ test: "Emails sent", steps: "-", expected: "The customer and admin emails arrive", actual: safe ? needsSubmit : w.emails?.note ?? "the QA inbox was not checked", result: "NOT CHECKED" });
  }
  out.push({
    test: "Saved in the admin dashboard",
    steps: "-",
    expected: "The test lead shows in the Laravel dashboard, complete and with the right price",
    actual: safe ? needsSubmit : "not checked by each run yet: open the Laravel dashboard, or use Delete test data > Preview in QA test mode",
    result: "NOT CHECKED",
  });
  return out;
}
