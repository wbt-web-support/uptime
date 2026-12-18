/** Reads the page for the journey (see journey.ts). It only looks: nothing is pressed or changed. */
import type { Frame, Page } from "playwright";
import { actionFromSelector, describeValue, plainUrl, type JourneyAction, type JourneyPage } from "./journey";

interface ActionLike {
  type: string;
  selector: string;
  value?: string;
  frame?: number;
}

// Plain strings on purpose: tsx adds helpers to functions that don't exist in the page.
// The question is the visible heading: one with "?" first, else the biggest one that
// isn't in the site's header, menu or footer. On a long page (a landing page) only its
// first screen counts, so "How do solar panels work?" further down isn't taken for it.
const PAGE_SCRIPT = String.raw`(function () {
  function shown(el) {
    var r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    var s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05;
  }
  function clean(t) { return (t || "").replace(/\s+/g, " ").trim(); }
  var best = "", bestScore = -1;
  var long = document.documentElement.scrollHeight > innerHeight * 2.5;
  var hs = document.querySelectorAll("h1, h2, h3, h4, h5, legend, [role=heading]");
  for (var i = 0; i < hs.length && i < 300; i++) {
    var el = hs[i], t = clean(el.innerText);
    if (t.length < 3 || t.length > 160 || !shown(el) || el.closest("header, nav, footer, button, label, a")) continue;
    var score = parseFloat(getComputedStyle(el).fontSize) || 0;
    if (t.indexOf("?") !== -1) score += 1000;
    if (long && el.getBoundingClientRect().top + scrollY < innerHeight) score += 5000;
    if (score > bestScore) { bestScore = score; best = t; }
  }
  var text = document.body ? document.body.innerText || "" : "";
  if (!best) {
    var lines = text.split(/\n+/).map(clean).filter(function (l) { return l.length > 5 && l.length < 160; });
    best = lines.filter(function (l) { return /\?$/.test(l); })[0] || "";
  }
  var sig = 0, all = clean(text);
  for (var k = 0; k < all.length; k++) sig = (sig * 31 + all.charCodeAt(k)) | 0;
  return { question: best, sig: sig };
})()`;

export async function readJourneyPage(page: Page, frameIndex?: number): Promise<JourneyPage> {
  const out: JourneyPage = { url: plainUrl(page.url()), question: "", sig: 0 };
  const frames = page.frames();
  const wanted = new Set<Frame>([frames[frameIndex ?? 0] ?? frames[0], frames[0]]);
  for (const frame of Array.from(wanted)) {
    const r = (await frame.evaluate(PAGE_SCRIPT).catch(() => null)) as { question: string; sig: number } | null;
    if (!r) continue;
    out.sig = (out.sig * 31 + r.sig) | 0;
    if (!out.question) out.question = r.question;
  }
  return out;
}

// The words a visitor sees on a button, or beside a field. Never the typed value.
const NAME_SCRIPT = new Function(
  "el",
  `var clean = function (t) { return (t || "").replace(/\\s+/g, " ").trim().slice(0, 80); };
   var label = clean(el.labels && el.labels[0] && el.labels[0].innerText);
   var tag = el.tagName, type = (el.type || "").toLowerCase();
   var field = tag === "TEXTAREA" || tag === "SELECT" || (tag === "INPUT" && !/^(button|submit|radio|checkbox|image)$/.test(type));
   var own = field ? "" : clean(el.innerText) || (/^(button|submit)$/.test(type) ? clean(el.value) : "");
   var img = el.querySelector && el.querySelector("img[alt]");
   return own || label || clean(el.getAttribute("aria-label")) || clean(el.getAttribute("placeholder")) || clean(el.getAttribute("title")) ||
     clean(img && img.alt) || clean((el.getAttribute("name") || el.id || "").replace(/[-_]+/g, " ").replace(/\\d+$/, ""));`
) as (el: Element) => string;

// What a visitor sees of it: the label or card around a hidden radio button or tick box
const SEEN_SCRIPT = new Function(
  "el",
  `var e = el.labels && el.labels[0] && el.getBoundingClientRect().width < 30 ? el.labels[0] : el;
   for (var i = 0; i < 4 && e.parentElement; i++) { var r = e.getBoundingClientRect(); if (r.width > 3 && r.height > 3) break; e = e.parentElement; }
   return e;`
) as (el: Element) => Element;

const KIND: Record<string, JourneyAction["kind"]> = { click: "pressed", fill: "filled", select: "chose", check: "ticked", upload: "uploaded" };

/**
 * The planned actions in plain words, with their place on the screen. Ones that aren't on
 * the page are left out: nothing will be pressed for them. Call it before the actions run.
 */
// An action named from its selector; an SMS code is never shown
function fromSelector(a: ActionLike, hideValues: boolean): JourneyAction {
  const action = actionFromSelector({ type: a.type, selector: a.selector, value: a.value });
  return hideValues && action.value ? { ...action, value: "the SMS code (hidden)" } : action;
}

export async function readJourneyActions(page: Page, actions: ActionLike[], hideValues = false): Promise<{ did: JourneyAction[]; selectors: string[] }> {
  const found: { action: JourneyAction; selector: string; seen: { boundingBox(): Promise<{ x: number; y: number; width: number; height: number } | null> } | null }[] = [];
  const once = new Set<string>();
  let scrolled = false;
  for (const a of actions) {
    const key = `${a.type}|${a.frame ?? 0}|${a.selector}`;
    if (!a.selector || once.has(key)) continue;
    once.add(key);
    try {
      const frame = page.frames()[a.frame ?? 0];
      if (!frame) continue;
      const visible = frame.locator(`${a.selector}:visible`).first();
      const target = (await visible.count()) > 0 ? visible : frame.locator(a.selector).first();
      if ((await target.count()) === 0) {
        // The walker can still find it by its words (e.g. "don't" written for "don’t"):
        // named from the selector, without a box on the picture
        found.push({ action: fromSelector(a, hideValues), selector: a.selector, seen: null });
        continue;
      }
      const name = (await target.evaluate(NAME_SCRIPT, undefined, { timeout: 1000 })) || "a button without any words";
      const seen = (await target.evaluateHandle(SEEN_SCRIPT, undefined, { timeout: 1000 })).asElement();
      // Bring the first one into view, as the click itself would
      if (seen && !scrolled) {
        await seen.scrollIntoViewIfNeeded({ timeout: 1000 }).catch(() => {});
        scrolled = true;
      }
      const value = a.type === "fill" || a.type === "select" ? (hideValues ? "the SMS code (hidden)" : a.value ? describeValue(a.value, `${a.selector} ${name}`) : undefined) : undefined;
      found.push({ action: { kind: KIND[a.type] ?? "pressed", name, ...(value ? { value } : {}) }, selector: a.selector, seen });
    } catch {
      // Gone or not readable: named from the selector, so the step still shows it
      found.push({ action: fromSelector(a, hideValues), selector: a.selector, seen: null });
    }
  }
  // Places are read last, once nothing scrolls any more
  const view = page.viewportSize() ?? (await page.evaluate("({ width: innerWidth, height: innerHeight })").catch(() => null) as { width: number; height: number } | null);
  for (const f of found) {
    const b = await f.seen?.boundingBox().catch(() => null);
    if (!b || !view) continue;
    const x1 = Math.max(0, b.x), y1 = Math.max(0, b.y);
    const x2 = Math.min(view.width, b.x + b.width), y2 = Math.min(view.height, b.y + b.height);
    if (x2 - x1 < 3 || y2 - y1 < 3) continue; // outside the picture
    const pct = (n: number, of: number) => Math.round((n / of) * 1000) / 10;
    f.action.box = { x: pct(x1, view.width), y: pct(y1, view.height), w: pct(x2 - x1, view.width), h: pct(y2 - y1, view.height) };
  }
  return { did: found.map((f) => f.action), selectors: found.map((f) => f.selector) };
}
