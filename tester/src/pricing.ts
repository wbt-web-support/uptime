/**
 * Pricing and conditions check.
 *
 * During every funnel test the prices shown on each step (£ values) are read from the
 * page. Then two kinds of checks run, both in code. The AI never decides whether a
 * price is right.
 *
 *  1. Sanity checks, without any rules. Anything odd is marked "Suspicious"; it is
 *     never a failure on its own:
 *     - £0, or a broken price (£NaN, £undefined, £null, "£" with no number)
 *     - a "Total" that isn't the sum of the items shown with it
 *     - the price going down after an option was added
 *     - different prices for the same answers (compared between runs, see comparePrices)
 *  2. Rules, one JSON file per funnel in tester/pricing-rules/ (see example.json):
 *     for a path of answers, the price expected (with a tolerance and a format such as
 *     £1,250), the step expected next, and how it must end. A disqualify case (for
 *     example homeowner = no) must end on the "sorry" message. A mismatch FAILS the
 *     test, with expected vs actual.
 */
import type { IssueCode } from "./issueCatalog";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// ---------------------------------------------------------------------------
// Reading the page
// ---------------------------------------------------------------------------

/** One £ value seen on a page, with the words around it. */
export interface PriceSeen {
  text: string;
  /** null = the page shows "£" with no usable number (£NaN, £undefined, ...) */
  value: number | null;
  /** The line it was on, e.g. "Total: £1,250" */
  context: string;
}

/** What one step showed: its prices and its headings. */
export interface StepPrices {
  prices: PriceSeen[];
  /** Headings and the start of the page text, to check "the step expected next" */
  heading: string;
  text: string;
}

// Runs in the page. A plain string on purpose (see HIDE_WEBDRIVER_SCRIPT in aiWalker.ts).
export const PRICE_SCRIPT = String.raw`(function () {
  var body = document.body ? document.body.innerText || "" : "";
  var lines = body.split(/\n+/);
  var prices = [];
  var re = /£\s*(NaN|undefined|null|[0-9][0-9,]*(?:\.[0-9]{1,2})?)?/g;
  for (var i = 0; i < lines.length && prices.length < 60; i++) {
    var line = lines[i].replace(/\s+/g, " ").trim();
    if (line.indexOf("£") === -1) continue;
    var m;
    re.lastIndex = 0;
    while ((m = re.exec(line)) && prices.length < 60) {
      prices.push({ text: m[0].trim(), raw: m[1] || "", context: line.slice(0, 160) });
    }
  }
  var heads = [];
  var hs = document.querySelectorAll("h1, h2, h3, legend, [role=heading]");
  for (var j = 0; j < hs.length && heads.length < 6; j++) {
    var t = (hs[j].innerText || "").replace(/\s+/g, " ").trim();
    if (t) heads.push(t.slice(0, 120));
  }
  return { prices: prices, heading: heads.join(" | "), text: body.replace(/\s+/g, " ").slice(0, 6000) };
})()`;

/** "1,250.50" -> 1250.5; "NaN" / "" -> null */
export function parsePrice(raw: string): number | null {
  if (!raw || /^(NaN|undefined|null)$/i.test(raw)) return null;
  const n = Number(raw.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

/** Turns what the page script returned into StepPrices. */
export function toStepPrices(raw: { prices: { text: string; raw: string; context: string }[]; heading: string; text: string }): StepPrices {
  return {
    prices: raw.prices.map((p) => ({ text: p.text, value: parsePrice(p.raw), context: p.context })),
    heading: raw.heading,
    text: raw.text,
  };
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

export interface PriceExpectation {
  /** The price in pounds, e.g. 1250 */
  price?: number;
  /** How far off it may be, in pounds (default 0) */
  tolerance?: number;
  /** How it must be written, as an example: "£1,250" (no pence, comma) or "£1,250.00" */
  format?: string;
  /** Which £ value is the price: a pattern matched against its line, e.g. "total|your price" */
  priceLabel?: string;
  /** The step right after the last answer must show this (pattern, matched against its headings and text) */
  nextStep?: string;
  /** How the run must end: "results" (thank-you / results page reached) or "disqualified" */
  ending?: "results" | "disqualified";
  /** For "disqualified": what the page must say (pattern), e.g. "sorry|not able to help|outside our area" */
  endingText?: string;
}

export interface PricingPath {
  name: string;
  /** The answers, in order, exactly as the buttons say them */
  answers: string[];
  expect: PriceExpectation;
}

export interface PricingRules {
  /** A name for people */
  funnel: string;
  /** Which funnel this file is for: matched against the funnel's URL (host + path), e.g. "funnels.webuildtrades.com/acme/boiler" */
  match: string;
  /** true for the example file: never used for a real funnel */
  example?: boolean;
  /** Defaults for every path */
  defaults?: Pick<PriceExpectation, "tolerance" | "format" | "priceLabel">;
  paths: PricingPath[];
  /** Answers that must end the funnel without a quote */
  disqualify?: PricingPath[];
}

const RULES_DIR = () => process.env.WBT_PRICING_RULES_DIR ?? path.join(__dirname, "..", "pricing-rules");

/** Every rules file (example.json included), read fresh each time. */
export function allRules(): { file: string; rules: PricingRules }[] {
  let files: string[] = [];
  try {
    files = readdirSync(RULES_DIR()).filter((f) => f.endsWith(".json") && !f.endsWith(".schema.json"));
  } catch {
    return [];
  }
  const out: { file: string; rules: PricingRules }[] = [];
  for (const file of files) {
    try {
      out.push({ file, rules: JSON.parse(readFileSync(path.join(RULES_DIR(), file), "utf-8")) });
    } catch (err) {
      console.error(`[pricing] ${file} is not valid JSON: ${err}`);
    }
  }
  return out;
}

const urlKey = (u: string) => {
  try {
    const x = new URL(u);
    return `${x.hostname.replace(/^www\./, "")}${x.pathname}`.toLowerCase().replace(/\/+$/, "");
  } catch {
    return u.toLowerCase();
  }
};

/** The rules for this funnel URL, or null. The example file never matches. */
export function rulesFor(funnelUrl: string): { file: string; rules: PricingRules } | null {
  const key = urlKey(funnelUrl);
  const hits = allRules().filter(({ rules }) => !rules.example && rules.match && key.startsWith(rules.match.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "")));
  // The most specific match wins
  hits.sort((a, b) => b.rules.match.length - a.rules.match.length);
  return hits[0] ?? null;
}

// ---------------------------------------------------------------------------
// Checking one run
// ---------------------------------------------------------------------------

export type PriceVerdict = "pass" | "fail" | "suspicious" | "not tested";

export interface PricingNote {
  /** What explains it (issueCatalog.ts): a rule mismatch or a Suspicious sanity note */
  code: IssueCode;
  kind: "zero" | "broken" | "total" | "went-down" | "different" | "rule";
  severity: "fail" | "suspicious";
  step: number | null;
  text: string;
}

export interface PathCheck {
  name: string;
  answers: string[];
  kind: "path" | "disqualify";
  verdict: PriceVerdict;
  expected: string;
  actual: string;
  notes: string[];
}

export interface PricingResult {
  /** "fail" only from a rule; "suspicious" from sanity checks; "pass" when a rule matched and held */
  status: PriceVerdict;
  rulesFile: string | null;
  /** The rule path this run's answers followed, when one matched */
  path: PathCheck | null;
  notes: PricingNote[];
  /** The main price of the run (the last price shown), for comparing runs */
  finalPrice: number | null;
  finalPriceText: string | null;
  answers: string[];
  /** Where the first £ value showed, and whether that is before the contact details */
  firstPrice?: FirstPrice;
  /** Item | API price | page price | expected | result, one row per product the page showed */
  rows?: PriceRow[];
  /** Products and prices the funnel's API sent that the pages reached never showed */
  apiOnly?: number;
  /** Which price source counts as correct (WBT_PRICE_SOURCE), in plain words */
  priceSource?: string;
}

export interface FirstPrice {
  /** The first step showing a usable £ value (null = no price shown at all) */
  step: number | null;
  text: string | null;
  /** The step where the contact details are asked (null = not reached) */
  contactStep: number | null;
  /** true = prices show before the contact details, so safe mode can check them */
  beforeContact: boolean | null;
}

/** One product price seen in an API answer the funnel received during the walk. */
export interface ApiPriceItem {
  item: string;
  price: number;
  /** The field it came from, e.g. "boiler_cost" */
  field: string;
  /** The API path, e.g. /api/get-products */
  from: string;
  /** The walk step it arrived on */
  step: number;
}

export type PriceRowResult = "PASS" | "FAIL" | "SUSPICIOUS" | "NOT CHECKED";

export interface PriceRow {
  item: string;
  source: "api" | "rules";
  apiPrice: number | null;
  pagePrice: number | null;
  pageText: string | null;
  /** The price that counts as correct */
  expected: number | null;
  step: number | null;
  result: PriceRowResult;
  note: string;
}

export interface RunForPricing {
  /** Prices the funnel's own API sent during the walk (see extractApiPrices) */
  apiPrices?: ApiPriceItem[];
  /** The step where the contact details were asked, when reached */
  contactStep?: number | null;
  completed: boolean;
  failure: string | null;
  answers: string[];
  steps: { stepNumber: number; url: string; prices?: StepPrices }[];
  /** The answers given on each step, in order (step number and answer text) */
  answerSteps: { step: number; label: string }[];
  /** Every answer picked, in order, including ones that stopped the quote and were replaced */
  allAnswers?: string[];
  /** Answers that brought up a "sorry, we can't help" message (the walker then picks another) */
  deadEndAnswers?: string[];
}

const gbp = (n: number) => `£${n.toLocaleString("en-GB", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;
const ADDING = /\b(add|yes|include|upgrade|extra|plus|with)\b|\+/i;

/** Does the shown text follow the format example? ("£1,250": comma for thousands, no pence) */
export function formatMatches(shown: string, example: string): boolean {
  const wantsPence = /\.\d{2}$/.test(example);
  const wantsComma = /\d,\d{3}/.test(example);
  const digits = shown.replace(/^£\s*/, "");
  if (wantsPence !== /\.\d{2}$/.test(digits)) return false;
  const whole = Number(digits.replace(/\..*$/, "").replace(/,/g, ""));
  if (whole >= 1000 && wantsComma !== /\d,\d{3}/.test(digits)) return false;
  if (/\s/.test(shown) !== /\s/.test(example)) return false;
  return true;
}

function sameAnswers(run: string[], rule: string[]): boolean {
  if (run.length < rule.length) return false;
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  return rule.every((a, i) => norm(run[i]) === norm(a) || norm(run[i]).includes(norm(a)));
}

/** The price a rule compares: the one whose line matches priceLabel, else the last one shown. */
function mainPrice(steps: RunForPricing["steps"], priceLabel?: string): { seen: PriceSeen; step: number } | null {
  const label = priceLabel ? new RegExp(priceLabel, "i") : null;
  for (let i = steps.length - 1; i >= 0; i--) {
    const prices = steps[i].prices?.prices ?? [];
    const hit = label ? prices.find((p) => label.test(p.context)) : prices.filter((p) => p.value !== null).at(-1) ?? prices.at(-1);
    if (hit) return { seen: hit, step: steps[i].stepNumber };
  }
  return null;
}

function sanityNotes(run: RunForPricing): PricingNote[] {
  const notes: PricingNote[] = [];
  const seenNote = new Set<string>();
  const add = (n: PricingNote) => {
    const key = `${n.kind}|${n.text}`;
    if (!seenNote.has(key)) {
      seenNote.add(key);
      notes.push(n);
    }
  };
  let previous: { value: number; step: number } | null = null;
  for (const s of run.steps) {
    const prices = s.prices?.prices ?? [];
    for (const p of prices) {
      if (p.value === null) add({ code: "PRICE_SUSPICIOUS", kind: "broken", severity: "suspicious", step: s.stepNumber, text: `Broken price "${p.text}" in "${p.context}"` });
      else if (p.value === 0) add({ code: "PRICE_SUSPICIOUS", kind: "zero", severity: "suspicious", step: s.stepNumber, text: `Price of £0 in "${p.context}"` });
    }
    // A "Total" line and other prices on the same step: the total should be their sum
    const total = prices.find((p) => /\btotal\b/i.test(p.context) && p.value !== null);
    const items = prices.filter((p) => p !== total && p.value !== null && !/\btotal|deposit|per month|monthly|\/mo|save|saving|was\b/i.test(p.context));
    if (total && items.length >= 2) {
      const sum = items.reduce((a, p) => a + (p.value ?? 0), 0);
      if (Math.abs(sum - (total.value ?? 0)) > 1) {
        add({ code: "PRICE_SUSPICIOUS", kind: "total", severity: "suspicious", step: s.stepNumber, text: `Total ${total.text} is not the sum of the items shown (${items.map((p) => p.text).join(" + ")} = ${gbp(sum)})` });
      }
    }
    // The price going down right after an option was added
    const headline = total ?? prices.filter((p) => p.value !== null).at(-1);
    if (headline?.value != null) {
      if (previous && headline.value < previous.value) {
        const answer = run.answerSteps.filter((a) => a.step > previous!.step && a.step <= s.stepNumber).map((a) => a.label).join(", ");
        if (answer && ADDING.test(answer)) {
          add({ code: "PRICE_SUSPICIOUS", kind: "went-down", severity: "suspicious", step: s.stepNumber, text: `Price went down from ${gbp(previous.value)} to ${headline.text} after adding "${answer}"` });
        }
      }
      previous = { value: headline.value, step: s.stepNumber };
    }
  }
  return notes;
}

/** Checks one rule path (or disqualify case) against a run that followed its answers. */
export function checkPath(rules: PricingRules, rule: PricingPath, kind: "path" | "disqualify", run: RunForPricing): PathCheck {
  const e = { ...rules.defaults, ...rule.expect };
  const notes: string[] = [];
  const expectedParts: string[] = [];
  const actualParts: string[] = [];
  let verdict: PriceVerdict = "pass";
  const fail = (note: string) => {
    verdict = "fail";
    notes.push(note);
  };

  // A disqualify case is usually a dead end the walker stepped back from: compare with
  // every answer it picked, the dead ends included
  const disqualify = e.ending === "disqualified" || kind === "disqualify";
  const taken = disqualify ? run.allAnswers ?? run.answers : run.answers;
  if (!sameAnswers(taken, rule.answers)) {
    return {
      name: rule.name,
      answers: rule.answers,
      kind,
      verdict: "not tested",
      expected: "-",
      actual: `answers taken: ${taken.join(" → ") || "none"}`,
      notes: ["The test couldn't follow these answers (a button with that text wasn't found)."],
    };
  }

  // The step expected after the last answer
  if (e.nextStep) {
    const lastAnswerStep = [...run.answerSteps].reverse().find((a) => a.label.toLowerCase().includes(rule.answers.at(-1)!.toLowerCase()))?.step ?? null;
    const next = lastAnswerStep === null ? null : run.steps.find((s) => s.stepNumber > lastAnswerStep);
    expectedParts.push(`next step: ${e.nextStep}`);
    const nextText = next?.prices ? `${next.prices.heading} ${next.prices.text}` : "";
    actualParts.push(`next step: ${next?.prices?.heading || (next ? next.url : "not reached")}`);
    if (!next || !new RegExp(e.nextStep, "i").test(nextText)) fail(`Expected the next step to show "${e.nextStep}"`);
  }

  // How it ends
  if (disqualify) {
    const pattern = e.endingText ?? "sorry|not eligible|unable to|can't help|cannot help|outside (of )?our|not available";
    expectedParts.push(`ends with: ${pattern}`);
    const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
    const last = norm(rule.answers.at(-1) ?? "");
    // The walker saw a "sorry" message right after the last answer of this case
    const deadEnd = (run.deadEndAnswers ?? []).some((a) => norm(a) === last || norm(a).includes(last));
    const shown = run.steps.some((s) => s.prices && new RegExp(pattern, "i").test(`${s.prices.heading} ${s.prices.text}`));
    const said = shown || deadEnd;
    actualParts.push(said ? "disqualify message shown" : run.completed ? "went on to a quote" : "no disqualify message");
    if (!said) fail(`Expected the funnel to stop with "${pattern}"`);
    // A quote reached only after the walker went back and picked another answer is fine
    if (run.completed && !deadEnd) fail("The funnel gave a quote although these answers should disqualify");
  } else if (e.ending === "results") {
    expectedParts.push("ends on the results page");
    actualParts.push(run.completed ? "results page reached" : `stopped: ${(run.failure ?? "").slice(0, 80)}`);
    if (!run.completed && !/safe mode/i.test(run.failure ?? "")) fail("Expected to reach the results page");
  }

  // The price
  if (e.price !== undefined) {
    const tol = e.tolerance ?? 0;
    expectedParts.unshift(`${gbp(e.price)}${tol ? ` ± ${gbp(tol)}` : ""}${e.format ? ` written like ${e.format}` : ""}`);
    const main = mainPrice(run.steps, e.priceLabel);
    if (!main) {
      actualParts.unshift("no price shown");
      if (/safe mode/i.test(run.failure ?? "")) {
        if (verdict === "pass") verdict = "not tested";
        notes.push("Safe mode stopped before the price was shown: the price needs a test submit (QA test mode) to be checked.");
      } else {
        fail("Expected a price, but none was shown");
      }
    } else {
      actualParts.unshift(`${main.seen.text} (step ${main.step})`);
      if (main.seen.value === null) fail(`The price is broken: "${main.seen.text}"`);
      else if (Math.abs(main.seen.value - e.price) > tol) fail(`Expected ${gbp(e.price)}${tol ? ` ± ${gbp(tol)}` : ""}, got ${main.seen.text}`);
      if (e.format && main.seen.value !== null && !formatMatches(main.seen.text, e.format)) fail(`Expected the price written like ${e.format}, got ${main.seen.text}`);
    }
  }

  return { name: rule.name, answers: rule.answers, kind, verdict, expected: expectedParts.join("; ") || "-", actual: actualParts.join("; ") || "-", notes };
}

/**
 * The pricing part of one funnel test: sanity notes always; when the run's answers
 * follow a rule path, that path's check too.
 */
export function checkPricing(funnelUrl: string, run: RunForPricing): PricingResult {
  const found = rulesFor(funnelUrl);
  const notes = sanityNotes(run);
  let pathCheck: PathCheck | null = null;
  if (found) {
    const rule =
      found.rules.paths.find((p) => sameAnswers(run.answers, p.answers)) ??
      found.rules.disqualify?.find((p) => sameAnswers(run.allAnswers ?? run.answers, p.answers));
    if (rule) {
      const kind = found.rules.paths.includes(rule) ? "path" : "disqualify";
      pathCheck = checkPath(found.rules, rule, kind, run);
      for (const n of pathCheck.notes) if (pathCheck.verdict === "fail") notes.unshift({ code: "PRICE_MISMATCH", kind: "rule", severity: "fail", step: null, text: `${rule.name}: ${n}` });
    }
  }
  const main = mainPrice(run.steps);
  const api = compareApiToPage(run.apiPrices ?? [], run.steps, apiIsTruth());
  const rows = [...api.rows];
  if (pathCheck && pathCheck.kind === "path") {
    rows.push({
      item: `Rule: ${pathCheck.name}`,
      source: "rules",
      apiPrice: null,
      pagePrice: main?.seen.value ?? null,
      pageText: main?.seen.text ?? null,
      expected: null,
      step: main?.step ?? null,
      result: pathCheck.verdict === "pass" ? "PASS" : pathCheck.verdict === "fail" ? "FAIL" : pathCheck.verdict === "suspicious" ? "SUSPICIOUS" : "NOT CHECKED",
      note: `expected ${pathCheck.expected}, shown ${pathCheck.actual}`,
    });
  }
  for (const r of api.rows) {
    if (r.result === "FAIL") notes.unshift({ code: "API_PRICE_MISMATCH", kind: "rule", severity: "fail", step: r.step, text: `${r.item}: the API says ${gbp(r.apiPrice!)}, the page ${r.note}` });
    else if (r.result === "SUSPICIOUS") notes.push({ code: "API_PRICE_MISMATCH", kind: "rule", severity: "suspicious", step: r.step, text: `${r.item}: the API says ${gbp(r.apiPrice!)}, the page ${r.note}` });
  }
  const apiFail = api.rows.some((r) => r.result === "FAIL");
  const anyPass = pathCheck?.verdict === "pass" || api.rows.some((r) => r.result === "PASS");
  const status: PriceVerdict =
    pathCheck?.verdict === "fail" || apiFail ? "fail" : notes.some((n) => n.severity === "suspicious") ? "suspicious" : anyPass ? "pass" : pathCheck ? pathCheck.verdict : "not tested";
  return {
    firstPrice: firstPriceOf(run.steps, run.contactStep ?? null),
    rows,
    apiOnly: api.apiOnly,
    priceSource: apiIsTruth()
      ? "The funnel's API (the Laravel dashboard) is the correct price: a different price on the page fails the test."
      : "Not confirmed yet: a page price different from the API is marked Suspicious, not failed. Set WBT_PRICE_SOURCE=api to make it fail.",
    status,
    rulesFile: found?.file ?? null,
    path: pathCheck,
    notes,
    finalPrice: main?.seen.value ?? null,
    finalPriceText: main?.seen.text ?? null,
    answers: run.answers,
  };
}

/** Same answers, different final price between two runs (mobile vs desktop, or two tests): Suspicious. */
export function comparePrices(a: { answers: string[]; finalPrice: number | null; finalPriceText: string | null }, b: { answers: string[]; finalPrice: number | null; finalPriceText: string | null }): PricingNote | null {
  if (a.finalPrice === null || b.finalPrice === null || a.answers.length === 0) return null;
  if (a.answers.join("|").toLowerCase() !== b.answers.join("|").toLowerCase()) return null;
  if (Math.abs(a.finalPrice - b.finalPrice) <= 0.5) return null;
  return { code: "PRICE_SUSPICIOUS", kind: "different", severity: "suspicious", step: null, text: `Same answers, different prices: ${a.finalPriceText} and ${b.finalPriceText}` };
}

// ---------------------------------------------------------------------------
// API prices vs the page
// ---------------------------------------------------------------------------

/** WBT_PRICE_SOURCE=api: the API is the correct price, and a different page price fails. */
export function apiIsTruth(): boolean {
  return (process.env.WBT_PRICE_SOURCE ?? "").trim().toLowerCase() === "api";
}

/** The first step showing a usable £ value, and whether it comes before the contact details. */
export function firstPriceOf(steps: RunForPricing["steps"], contactStep: number | null): FirstPrice {
  for (const s of steps) {
    const p = (s.prices?.prices ?? []).find((x) => x.value !== null && x.value > 0);
    if (p) return { step: s.stepNumber, text: p.text, contactStep, beforeContact: contactStep === null ? true : s.stepNumber < contactStep };
  }
  return { step: null, text: null, contactStep, beforeContact: null };
}

const NAME_KEY = /(^|_|-)(name|title|label|model|package|product)$/i;
const PRICE_KEY = /(price|cost|total|amount|rrp)/i;
const NOT_PRICE_KEY = /(_id|id$|_at$|percent|count|qty|quantity|type|status|currency|label|text|vat_rate|monthly_?term|months|apr)/i;
const PERSONAL_KEY = /e-?mail|phone|mobile|postcode|address|first_?name|last_?name|surname|customer_?name/i;
const MAX_API_ITEMS = 200;

const asNumber = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && /^\s*£?\s*\d[\d,]*(\.\d+)?\s*$/.test(v)) return Number(v.replace(/[£,\s]/g, ""));
  return null;
};

/**
 * Pure: product name + price pairs in one API answer. An object counts when it has a
 * name-like field and one or more price-like fields. Objects holding personal details
 * (email, phone, postcode, address, names of people) are skipped whole.
 */
export function extractApiPrices(json: unknown, from: string, step: number, limit = MAX_API_ITEMS): ApiPriceItem[] {
  const out: ApiPriceItem[] = [];
  const walk = (node: unknown, depth: number) => {
    if (out.length >= limit || depth > 8 || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const n of node) walk(n, depth + 1);
      return;
    }
    const obj = node as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.some((k) => PERSONAL_KEY.test(k))) return;
    const nameKey = keys.find((k) => NAME_KEY.test(k) && typeof obj[k] === "string" && (obj[k] as string).trim().length >= 2 && (obj[k] as string).length <= 120);
    if (nameKey) {
      for (const k of keys) {
        if (!PRICE_KEY.test(k) || NOT_PRICE_KEY.test(k)) continue;
        const v = asNumber(obj[k]);
        if (v === null || v <= 0 || v >= 1_000_000) continue;
        out.push({ item: (obj[nameKey] as string).replace(/\s+/g, " ").trim(), price: v, field: k, from, step });
        if (out.length >= limit) return;
      }
    }
    for (const k of keys) if (obj[k] && typeof obj[k] === "object") walk(obj[k], depth + 1);
  };
  walk(json, 0);
  return out;
}

const norm = (t: string) => t.toLowerCase().replace(/&amp;/g, "&").replace(/[^a-z0-9£.]+/g, " ").trim();
const near = (a: number, b: number) => Math.abs(a - b) < 0.01;

/**
 * Pure: for each API product the page showed (its name in the page text), is the
 * API's price shown on that same step? Products never shown are only counted.
 * apiIsCorrect: a different price fails; otherwise it is Suspicious.
 */
export function compareApiToPage(items: ApiPriceItem[], steps: RunForPricing["steps"], apiIsCorrect: boolean): { rows: PriceRow[]; apiOnly: number } {
  const rows: PriceRow[] = [];
  const seen = new Set<string>();
  let apiOnly = 0;
  for (const it of items) {
    const key = `${norm(it.item)}|${it.price}|${it.field}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const name = norm(it.item);
    // Steps from the one the answer arrived on: the page that shows it comes after
    const shownOn = steps.filter((s) => s.stepNumber >= it.step && s.prices && name.length >= 3 && norm(s.prices.text).includes(name));
    if (shownOn.length === 0) {
      apiOnly++;
      continue;
    }
    const step = shownOn[0];
    const values = (step.prices?.prices ?? []).filter((p) => p.value !== null);
    const same = values.find((p) => near(p.value!, it.price));
    const withVat = values.find((p) => near(p.value!, Math.round(it.price * 1.2 * 100) / 100));
    const base = { item: it.item, source: "api" as const, apiPrice: it.price, expected: apiIsCorrect ? it.price : null, step: step.stepNumber };
    if (same) {
      rows.push({ ...base, pagePrice: same.value, pageText: same.text, result: "PASS", note: `shown as ${same.text} (from ${it.from}, field ${it.field})` });
    } else if (withVat) {
      rows.push({ ...base, pagePrice: withVat.value, pageText: withVat.text, result: "SUSPICIOUS", note: `shows ${withVat.text}: the API price with 20% VAT added (from ${it.from}, field ${it.field}). Check which one is meant.` });
    } else {
      const list = values.slice(0, 5).map((p) => p.text).join(", ");
      rows.push({
        ...base,
        pagePrice: null,
        pageText: null,
        result: apiIsCorrect ? "FAIL" : "SUSPICIOUS",
        note: `shows the product but not ${gbp(it.price)}${list ? ` (prices on that page: ${list})` : " (no price on that page)"}. From ${it.from}, field ${it.field}.`,
      });
    }
  }
  return { rows, apiOnly };
}
