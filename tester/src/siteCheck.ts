/**
 * Whole-website design check.
 *
 * Finds the website's pages (sitemap.xml first, the page's own links otherwise), opens
 * each one on mobile and desktop, and looks for design problems:
 *
 *  1. Checks done in code first, no AI (cheap, and the same answer every time):
 *     - page wider than the screen (sideways scrolling)
 *     - tap targets smaller than 44px (mobile)
 *     - text smaller than 14px (mobile)
 *     - text cut off by its box, and text overlapping other text
 *     - broken images
 *     - console errors
 *     - links to this website's own pages that don't work
 *  2. The AI screenshot review, only for key pages (homepage, quote, contact, service
 *     pages...) and pages the code checks flagged, to keep the AI cost down. Each review
 *     is cached by the page's content: a page that hasn't changed isn't reviewed again.
 *
 * Results are notes, never failures. It NEVER fills in or submits anything: it doesn't
 * click or type at all, and every request other than GET/HEAD is blocked (so no form
 * can be sent, even by the page's own scripts). Tracking hits are not sent either.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import {
  HEADLESS,
  HIDE_WEBDRIVER_SCRIPT,
  VIEWPORT_CONFIGS,
  checkUiIssues,
  privacyScreenshotOptions,
  type ViewportName,
} from "./aiWalker";
import { classifyOutbound } from "./qa/network";
import { linkStatus, TESTER_HEADER } from "./linkCheck";
import { DESIGN_CODE, type IssueCode } from "./issueCatalog";

export const DEFAULT_MAX_PAGES = 30;
const VIEWPORTS: ViewportName[] = ["mobile", "desktop"];
// Links checked per website at most (each is one small request)
const MAX_LINK_CHECKS = 150;
// Pages listed in the "pages checked" list at most (found, opened or not)
const MAX_LISTED = 500;
const AI_REVIEWS_AT_ONCE = 4;
// AI screenshot reviews per run at most (key pages first, then the most flagged)
const MAX_AI_REVIEWS = Number(process.env.WBT_SITE_AI_REVIEW_MAX || 20);
const PAGE_TIMEOUT_MS = 30_000;

// Key pages: always given the AI review (when the AI budget allows)
const KEY_PAGE = /quote|contact|pric|cost|finance|book|boiler|heat-?pump|ashp|solar|batter|ev-?charg|charger|air-?con|roof|service|about/i;
// Not web pages, or pages a design check has no business opening
const SKIP_URL = /\.(pdf|jpe?g|png|gif|svg|webp|avif|ico|zip|rar|docx?|xlsx?|pptx?|mp4|mov|mp3|wav|xml|json|txt|css|js|woff2?)(\?|$)|\/wp-(admin|login|json)|\/feed\/?$|\/(cart|checkout|basket|my-account|logout|login)\b|add-to-cart|[?&](s|replytocom)=/i;

// ---------------------------------------------------------------------------
// Result shapes (saved in funnel_reports, kind "site_ui")
// ---------------------------------------------------------------------------
export type ProblemKind =
  | "overflow"
  | "small-tap"
  | "small-text"
  | "clipped-text"
  | "overlap"
  | "broken-image"
  | "console-error"
  | "broken-link"
  | "ai";

export interface PageFinding {
  kind: ProblemKind;
  /** Plain-words description, e.g. 'Tap target smaller than 44px: "Menu" (32×32px)' */
  text: string;
  /** Groups the same problem across pages (e.g. the same header link everywhere) */
  key: string;
}

export interface PageViewportResult {
  ok: boolean;
  error: string | null;
  findings: PageFinding[];
  screenshot: string | null;
  ai: "reviewed" | "cached" | "skipped" | "budget";
}

export interface SitePageResult {
  url: string;
  path: string;
  title: string;
  key: boolean;
  viewports: Partial<Record<ViewportName, PageViewportResult>>;
}

export interface RepeatedProblem {
  key: string;
  kind: ProblemKind;
  /** What explains it (issueCatalog.ts) */
  code: IssueCode;
  text: string;
  pages: { path: string; viewport: ViewportName }[];
  screenshot: string | null;
}

export interface SiteCheckResult {
  site: string;
  startUrl: string;
  startedAt: string;
  finishedAt: string;
  /** Where the page list came from */
  source: "sitemap" | "links";
  maxPages: number;
  pages: SitePageResult[];
  /** Same problem on several pages, most widespread first */
  problems: RepeatedProblem[];
  counts: Record<ProblemKind, number>;
  aiReviews: { reviewed: number; cached: number; skipped: number };
  stopped: boolean;
  /** Every page of the website found, checked or not, with the reason when not */
  coverage?: CoverageRow[];
  coverageCounts?: CoverageCounts;
}

export type CoverageStatus = "checked" | "failed" | "not checked";
export type CoverageSource = "sitemap" | "links";

/** One page of the website in the "pages checked" list */
export interface CoverageRow {
  url: string;
  path: string;
  title: string;
  status: CoverageStatus;
  /** checked: "No problems" / "3 problems"; failed: what went wrong; not checked: "" */
  result: string;
  /** Why it was not checked (empty when checked) */
  reason: string;
  /** Where the tester found it: the sitemap, a link on a checked page, or both */
  foundIn: CoverageSource[];
}

export interface CoverageCounts {
  found: number;
  checked: number;
  failed: number;
  notChecked: number;
}

// ---------------------------------------------------------------------------
// 1. Finding the pages
// ---------------------------------------------------------------------------
const bareHost = (h: string) => h.toLowerCase().replace(/^www\./, "");

/** Same website (same host, www or not); returns the clean URL, pages and files alike. */
function sameSite(raw: string, base: URL): string | null {
  try {
    const u = new URL(raw, base);
    if (!/^https?:$/.test(u.protocol) || bareHost(u.hostname) !== bareHost(base.hostname)) return null;
    u.hash = "";
    u.protocol = base.protocol;
    u.host = base.host;
    return u.toString();
  } catch {
    return null;
  }
}

/** Same website and a page worth opening; returns the clean URL. */
function samePage(raw: string, base: URL): string | null {
  const href = sameSite(raw, base);
  return href && !SKIP_URL.test(href) ? href : null;
}

/** Why a link of the website is never opened by the check, in plain words (null = it is a page). */
export function skipReason(url: string): string | null {
  if (!SKIP_URL.test(url)) return null;
  const m = url.match(/\.([a-z0-9]+)(\?|$)/i);
  if (m && !/^(php|html?|aspx?)$/i.test(m[1])) return `a file, not a page (${m[1].toUpperCase()})`;
  if (/\/wp-(admin|login|json)/i.test(url)) return "the website's admin or login, not a page for visitors";
  if (/\/feed\/?$/i.test(url)) return "a news feed, not a page";
  if (/\/(cart|checkout|basket|add-to-cart)|add-to-cart/i.test(url)) return "a shop basket or checkout: never opened, so nothing is bought";
  if (/\/(my-account|logout|login)\b/i.test(url)) return "an account or login page";
  return "a search or comment link, not a page";
}

async function fetchText(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { headers: TESTER_HEADER, signal: AbortSignal.timeout(15_000), redirect: "follow" });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}

/** Page URLs from sitemap.xml (and the sitemaps it lists), same website only. */
async function fromSitemap(start: URL, max: number): Promise<{ pages: string[]; all: string[] }> {
  const queue = [`${start.origin}/sitemap.xml`, `${start.origin}/sitemap_index.xml`, `${start.origin}/wp-sitemap.xml`];
  const seenMaps = new Set<string>();
  const pages: string[] = [];
  const all: string[] = [];
  // Enough to list every page in the "pages checked" list, not only the ones opened
  const listMax = Math.max(max * 3, MAX_LISTED);
  while (queue.length && seenMaps.size < 10 && pages.length < listMax) {
    const mapUrl = queue.shift()!;
    if (seenMaps.has(mapUrl)) continue;
    seenMaps.add(mapUrl);
    const xml = await fetchText(mapUrl);
    if (!xml || !/<(urlset|sitemapindex)\b/i.test(xml)) continue;
    const locs = [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)\s*(?:\]\]>)?\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, "&"));
    if (/<sitemapindex\b/i.test(xml)) {
      // Page sitemaps first, then the rest (posts, categories...)
      const maps = locs.filter((l) => samePageMap(l, start));
      queue.push(...maps.filter((l) => /page/i.test(l)), ...maps.filter((l) => !/page/i.test(l)));
    } else {
      for (const loc of locs) {
        const any = sameSite(loc, start);
        if (any) all.push(any);
        const clean = samePage(loc, start);
        if (clean) pages.push(clean);
      }
    }
  }
  return { pages, all };
}

function samePageMap(raw: string, base: URL): boolean {
  try {
    return bareHost(new URL(raw).hostname) === bareHost(base.hostname);
  } catch {
    return false;
  }
}

/**
 * One page, however it is linked: "/solar" and "/solar/" are the same page (the site
 * redirects one to the other), so only one of them is opened and listed.
 */
export function pageKey(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname.replace(/\/+$/, "") || "/"}${u.search}`;
  } catch {
    return url;
  }
}

/** The page list: homepage first, then key pages, then the rest, max pages in all. */
export function orderPages(start: URL, urls: string[], max: number): string[] {
  const home = samePage(start.origin + "/", start)!;
  // The first way each page was found is kept
  const byKey = new Map<string, string>();
  for (const u of [home, ...urls]) if (!byKey.has(pageKey(u))) byKey.set(pageKey(u), u);
  const unique = [...byKey.values()];
  const depth = (u: string) => new URL(u).pathname.split("/").filter(Boolean).length;
  const rest = unique.filter((u) => u !== home).sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
  const key = rest.filter((u) => KEY_PAGE.test(new URL(u).pathname));
  const other = rest.filter((u) => !KEY_PAGE.test(new URL(u).pathname));
  return [home, ...key, ...other].slice(0, max);
}

// ---------------------------------------------------------------------------
// 2. The checks done in code, inside the page. A plain string on purpose: the
// build step must not rewrite it (see HIDE_WEBDRIVER_SCRIPT in aiWalker.ts).
// ---------------------------------------------------------------------------
const PAGE_CHECKS_SCRIPT = String.raw`(function (mobile, deviceWidth) {
  function visible(el) {
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || r.right <= 0 || r.bottom <= 0) return false;
    var s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05;
  }
  function label(el) {
    var t = (el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("alt") || "").replace(/\s+/g, " ").trim();
    if (!t) { var img = el.querySelector && el.querySelector("img[alt]"); if (img) t = img.getAttribute("alt"); }
    // A link with no text (e.g. an image or icon link): say where it goes instead of "<a>"
    if (!t && el.tagName === "A" && el.getAttribute("href")) {
      var href = el.getAttribute("href");
      try { var u = new URL(href, location.href); href = u.host === location.host ? (u.pathname + u.hash) : (u.host + u.pathname); } catch (e) {}
      t = "link to " + href;
    }
    return (t || "<" + el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + ">").slice(0, 50);
  }
  function fixedOrSticky(el) {
    for (var n = el, i = 0; n && n !== document.body && i < 15; n = n.parentElement, i++) {
      var p = getComputedStyle(n).position;
      if (p === "fixed" || p === "sticky") return true;
    }
    return false;
  }
  var out = { overflow: null, smallTargets: [], smallTargetCount: 0, smallText: [], smallTextCount: 0, clipped: [], overlaps: [], brokenImages: [], links: [], title: document.title || "", contentKey: "" };
  // The device's own width: on mobile, Chrome zooms out to fit a wide page, so innerWidth grows with it
  var vw = deviceWidth || window.innerWidth;

  // Wider than the screen: what sticks out furthest
  var sw = document.documentElement.scrollWidth;
  if (sw > vw + 2) {
    var offenders = [];
    var all = document.body ? document.body.getElementsByTagName("*") : [];
    for (var i = 0; i < all.length && offenders.length < 200; i++) {
      var r = all[i].getBoundingClientRect();
      if (r.right > vw + 2 && r.width > 0 && r.height > 0) offenders.push({ el: all[i], right: r.right });
    }
    offenders.sort(function (a, b) { return b.right - a.right; });
    out.overflow = { scrollWidth: sw, viewportWidth: vw, examples: offenders.slice(0, 3).map(function (o) { return label(o.el) + " (" + Math.round(o.right) + "px)"; }) };
  }

  var clickable = "a[href], button, input:not([type=hidden]), select, textarea, [role=button], [onclick]";
  if (mobile) {
    // Tap targets: only the outermost clickable thing, and not a link inside a sentence
    var targets = document.querySelectorAll(clickable);
    var seen = {};
    for (var j = 0; j < targets.length; j++) {
      var el = targets[j];
      if (el.parentElement && el.parentElement.closest(clickable)) continue;
      if (!visible(el)) continue;
      if (el.tagName === "A") {
        var parentText = (el.parentElement && el.parentElement.innerText || "").trim();
        var own = (el.innerText || "").trim();
        if (getComputedStyle(el).display === "inline" && parentText.length > own.length + 20) continue;
      }
      var tr = el.getBoundingClientRect();
      if (tr.width < 44 || tr.height < 44) {
        out.smallTargetCount++;
        var name = label(el);
        if (!seen[name] && out.smallTargets.length < 8) { seen[name] = 1; out.smallTargets.push({ label: name, w: Math.round(tr.width), h: Math.round(tr.height) }); }
      }
    }
    // Text smaller than 14px
    var walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    var n, seenText = {};
    while ((n = walker.nextNode())) {
      var txt = (n.nodeValue || "").replace(/\s+/g, " ").trim();
      if (txt.length < 3 || !n.parentElement || !visible(n.parentElement)) continue;
      var size = parseFloat(getComputedStyle(n.parentElement).fontSize);
      if (size < 14) {
        out.smallTextCount++;
        var snip = txt.slice(0, 40);
        if (!seenText[snip] && out.smallText.length < 8) { seenText[snip] = 1; out.smallText.push({ text: snip, size: Math.round(size * 10) / 10 }); }
      }
    }
  }

  // Text cut off by its own box, and text on top of other text
  var textEls = [];
  var candidates = document.querySelectorAll("h1, h2, h3, h4, h5, h6, p, a, button, label, li, span, td, th, div");
  for (var k = 0; k < candidates.length && textEls.length < 400; k++) {
    var c = candidates[k];
    var direct = "";
    for (var m = 0; m < c.childNodes.length; m++) if (c.childNodes[m].nodeType === 3) direct += c.childNodes[m].nodeValue;
    if (direct.replace(/\s+/g, "").length < 2 || !visible(c)) continue;
    textEls.push(c);
    var cs = getComputedStyle(c);
    var hides = /(hidden|clip)/.test(cs.overflow + cs.overflowX + cs.overflowY) || cs.textOverflow === "ellipsis";
    if (hides && (c.scrollWidth > c.clientWidth + 2 || c.scrollHeight > c.clientHeight + 2) && out.clipped.length < 8) {
      out.clipped.push(label(c));
    }
  }
  var rects = textEls.filter(function (e) { return !fixedOrSticky(e); }).map(function (e) { return { el: e, r: e.getBoundingClientRect() }; });
  for (var a = 0; a < rects.length && out.overlaps.length < 8; a++) {
    for (var b = a + 1; b < rects.length && out.overlaps.length < 8; b++) {
      var A = rects[a], B = rects[b];
      if (A.el.contains(B.el) || B.el.contains(A.el)) continue;
      var w = Math.min(A.r.right, B.r.right) - Math.max(A.r.left, B.r.left);
      var h = Math.min(A.r.bottom, B.r.bottom) - Math.max(A.r.top, B.r.top);
      if (w <= 0 || h <= 0) continue;
      var smaller = Math.min(A.r.width * A.r.height, B.r.width * B.r.height);
      if (w * h > 0.3 * smaller) out.overlaps.push(label(A.el) + " / " + label(B.el));
    }
  }

  // Images that failed to load
  var imgs = document.images;
  for (var q = 0; q < imgs.length; q++) {
    var im = imgs[q];
    // An empty src (a photo-upload preview waiting for a picture) is not a broken image:
    // the browser would name the page itself as its address
    var given = (im.getAttribute("src") || "").trim();
    if (!im.currentSrc && (given === "" || given === "#")) continue;
    var src = im.currentSrc || im.src;
    if (src && im.complete && im.naturalWidth === 0 && out.brokenImages.length < 10) out.brokenImages.push(src.slice(0, 200));
  }

  // Links on the page (checked by the tester, not here)
  var anchors = document.querySelectorAll("a[href]");
  for (var z = 0; z < anchors.length; z++) out.links.push(anchors[z].href);

  // What the page shows, for the AI review cache
  var srcs = [];
  for (var y = 0; y < imgs.length && y < 100; y++) srcs.push(imgs[y].currentSrc || imgs[y].src);
  out.contentKey = (document.body ? document.body.innerText : "") + "|" + srcs.join(",") + "|" + sw;
  return out;
})`;

// Runs in every page before its own scripts: forms can't be sent at all, whether by a
// visitor's click (there are none here) or by the page's own script. Requests other than
// GET/HEAD are blocked on the network too (see openPage), as a second lock.
const NO_FORM_SENDING_SCRIPT = `(function () {
  var noop = function () {};
  try { HTMLFormElement.prototype.submit = noop; } catch (e) {}
  try { HTMLFormElement.prototype.requestSubmit = noop; } catch (e) {}
  document.addEventListener("submit", function (e) { e.preventDefault(); e.stopImmediatePropagation(); }, true);
})();`;

interface PageChecks {
  overflow: { scrollWidth: number; viewportWidth: number; examples: string[] } | null;
  smallTargets: { label: string; w: number; h: number }[];
  smallTargetCount: number;
  smallText: { text: string; size: number }[];
  smallTextCount: number;
  clipped: string[];
  overlaps: string[];
  brokenImages: string[];
  links: string[];
  title: string;
  contentKey: string;
}

// ---------------------------------------------------------------------------
// 3. The AI review cache: content hash -> what the AI said
// ---------------------------------------------------------------------------
const dataDir = () => process.env.DATA_DIR ?? path.join(__dirname, "..");
const cacheFile = () => path.join(dataDir(), "site-ui-review-cache.json");
type ReviewCache = Record<string, { issues: string[]; at: string }>;

function readCache(): ReviewCache {
  try {
    return JSON.parse(readFileSync(cacheFile(), "utf-8"));
  } catch {
    return {};
  }
}

function writeCache(cache: ReviewCache) {
  // Keep the newest 2000 entries
  const entries = Object.entries(cache).sort((a, b) => b[1].at.localeCompare(a[1].at)).slice(0, 2000);
  mkdirSync(dataDir(), { recursive: true });
  writeFileSync(cacheFile(), JSON.stringify(Object.fromEntries(entries)));
}

// ---------------------------------------------------------------------------
// 4. Broken internal links (checked once per website, shared by all pages)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------
export interface SiteCheckOptions {
  maxPages?: number;
  screenshotDir: string;
  onProgress?: (message: string) => void;
  shouldStop?: () => boolean;
  /** One page at a time, for a website that blocked the tester before (default: mobile and desktop together) */
  oneAtATime?: boolean;
}

async function openPage(browser: Browser, viewport: ViewportName) {
  const cfg = VIEWPORT_CONFIGS[viewport];
  const context = await browser.newContext({
    viewport: cfg.viewport,
    isMobile: cfg.isMobile,
    hasTouch: cfg.hasTouch,
    deviceScaleFactor: Math.min(cfg.deviceScaleFactor, 2),
    userAgent: cfg.userAgent,
  });
  await context.addInitScript({ content: HIDE_WEBDRIVER_SCRIPT });
  await context.addInitScript({ content: NO_FORM_SENDING_SCRIPT });
  // Requests of the page stopped here since it was opened: errors they cause are ours
  const blocked = { count: 0 };
  // Never send anything: only GET/HEAD requests go out, and no tracking hits
  await context.route("**/*", (route) => {
    const req = route.request();
    if (req.method() !== "GET" && req.method() !== "HEAD") {
      blocked.count++;
      return route.abort("blockedbyclient");
    }
    const kind = classifyOutbound(new URL(req.url()));
    if (kind === "ga" || kind === "ads" || kind === "meta" || kind === "crm" || kind === "finance") {
      return route.fulfill({ status: 204, body: "" });
    }
    // The tester header only on page loads, not on third-party requests
    const isNavigation = (() => {
      try {
        return req.isNavigationRequest();
      } catch {
        return false;
      }
    })();
    return route.continue(isNavigation ? { headers: { ...req.headers(), ...TESTER_HEADER } } : undefined);
  });
  const page = await context.newPage();
  return { context, page, blocked };
}

// What a page logs when one of its own requests is refused
const REQUEST_REFUSED = /failed to fetch|fetch failed|load failed|networkerror|network error|no connection|ERR_BLOCKED|unable to load .{0,30}(settings|config)|failed to (load|parse) .{0,30}(response|settings|config)|reported an error without a message/i;

/**
 * The errors that are the website's own. This check refuses every request that could send
 * something, and a page logs an error when its request is refused (or an empty one, as its
 * error has no text). With a request refused on the page, those errors are ours: leave them
 * out. The funnel tests don't refuse such requests, so a real one still shows there.
 */
export function websiteErrors(errors: string[], refused: number): string[] {
  return refused > 0 ? errors.filter((e) => !REQUEST_REFUSED.test(e)) : errors;
}

function findingsOf(checks: PageChecks, consoleErrors: string[], failedImages: Map<string, number>, mobile: boolean): PageFinding[] {
  const f: PageFinding[] = [];
  if (checks.overflow) {
    const extra = checks.overflow.scrollWidth - checks.overflow.viewportWidth;
    f.push({
      kind: "overflow",
      text: `Page is ${extra}px wider than the screen (sideways scrolling)${checks.overflow.examples.length ? `: ${checks.overflow.examples.join(", ")}` : ""}`,
      key: `overflow|${checks.overflow.examples[0] ?? ""}`,
    });
  }
  if (mobile) {
    for (const t of checks.smallTargets) {
      f.push({ kind: "small-tap", text: `Tap target smaller than 44px: "${t.label}" (${t.w}×${t.h}px)`, key: `small-tap|${t.label.toLowerCase()}` });
    }
    if (checks.smallTargetCount > checks.smallTargets.length) {
      f.push({ kind: "small-tap", text: `…and ${checks.smallTargetCount - checks.smallTargets.length} more small tap targets on this page`, key: `small-tap-more|${checks.smallTargetCount}` });
    }
    for (const t of checks.smallText) {
      f.push({ kind: "small-text", text: `Text smaller than 14px (${t.size}px): "${t.text}"`, key: `small-text|${t.text.toLowerCase()}` });
    }
    if (checks.smallTextCount > checks.smallText.length) {
      f.push({ kind: "small-text", text: `…and ${checks.smallTextCount - checks.smallText.length} more bits of small text on this page`, key: `small-text-more|${checks.smallTextCount}` });
    }
  }
  for (const c of checks.clipped) f.push({ kind: "clipped-text", text: `Text cut off by its box: "${c}"`, key: `clipped|${c.toLowerCase()}` });
  for (const o of checks.overlaps) f.push({ kind: "overlap", text: `Text overlapping other text: ${o}`, key: `overlap|${o.toLowerCase()}` });
  // One line per image, whether the page or the network noticed it
  for (const src of [...new Set([...checks.brokenImages, ...failedImages.keys()])].slice(0, 10)) {
    const status = failedImages.get(src);
    f.push({ kind: "broken-image", text: `Image doesn't load: ${src}${status ? ` (${status})` : ""}`, key: `img|${src}` });
  }
  for (const e of [...new Set(consoleErrors)].slice(0, 5)) {
    f.push({ kind: "console-error", text: `Console error: ${e.slice(0, 200)}`, key: `console|${e.slice(0, 120)}` });
  }
  return f;
}

export async function checkWholeSite(startUrl: string, opts: SiteCheckOptions): Promise<SiteCheckResult> {
  const log = (m: string) => (opts.onProgress ?? (() => {}))(m);
  const stop = opts.shouldStop ?? (() => false);
  const maxPages = Math.max(1, Math.min(200, opts.maxPages ?? DEFAULT_MAX_PAGES));
  const start = new URL(startUrl);
  const startedAt = new Date().toISOString();
  mkdirSync(opts.screenshotDir, { recursive: true });

  // 1. The pages
  log("Looking for the website's pages in sitemap.xml...");
  let source: "sitemap" | "links" = "sitemap";
  const sitemap = await fromSitemap(start, maxPages);
  let urls = sitemap.pages;
  // Every link of this website found, opened or not, and where it was found
  const found = new Map<string, Set<CoverageSource>>();
  const addFound = (url: string, from: CoverageSource) => {
    if (!found.has(url) && found.size >= MAX_LISTED) return;
    if (!found.has(url)) found.set(url, new Set());
    found.get(url)!.add(from);
  };
  for (const u of sitemap.all) addFound(u, "sitemap");
  const linkStatuses = new Map<string, number | string>();
  let list: string[] = [];
  const browser = await chromium.launch({ headless: HEADLESS, channel: "chrome", args: ["--disable-blink-features=AutomationControlled"] });
  const cache = readCache();
  const aiReviews = { reviewed: 0, cached: 0, skipped: 0 };
  const pages: SitePageResult[] = [];
  const linksToCheck = new Map<string, Set<string>>(); // link -> paths it's on
  try {
    if (urls.length === 0) {
      source = "links";
      log("No sitemap.xml: following the links on the homepage instead...");
      // Breadth first from the homepage, reading links only (nothing clicked)
      const { context, page } = await openPage(browser, "desktop");
      const crawled: string[] = [];
      const queue = [samePage(start.origin + "/", start)!];
      const visited = new Set<string>();
      // Opens at most maxPages pages, but keeps every link it reads for the "pages checked" list
      while (queue.length && visited.size < maxPages && !stop()) {
        const next = queue.shift()!;
        // "/solar" and "/solar/" are one page: opened once
        if (visited.has(pageKey(next))) continue;
        visited.add(pageKey(next));
        try {
          await page.goto(next, { waitUntil: "domcontentloaded", timeout: PAGE_TIMEOUT_MS });
          // Links a script adds (often the footer: privacy, terms) only show once the page has loaded
          await page.waitForLoadState("load", { timeout: 5000 }).catch(() => {});
          const hrefs = (await page.evaluate(`Array.from(document.querySelectorAll("a[href]"), function (a) { return a.href; })`)) as string[];
          for (const h of hrefs) {
            const any = sameSite(h, start);
            if (any) addFound(any, "links");
            const clean = samePage(h, start);
            if (clean && !crawled.includes(clean) && crawled.length < MAX_LISTED) {
              crawled.push(clean);
              queue.push(clean);
            }
          }
        } catch {
          // a page that won't open is found again (and reported) below
        }
      }
      urls = crawled;
      await context.close();
    }
    list = orderPages(start, urls, maxPages);
    log(`Checking ${list.length} page${list.length === 1 ? "" : "s"} on mobile and desktop (from ${source === "sitemap" ? "sitemap.xml" : "the website's links"})...`);

    // 2. Each page, each device: the checks done in code, and a screenshot
    const pending: { page: SitePageResult; viewport: ViewportName; shot: string; hash: string; score: number }[] = [];
    const checkDevice = async (viewport: ViewportName, from = 0) => {
      const { context, page, blocked } = await openPage(browser, viewport);
      for (let i = from; i < list.length && !stop(); i++) {
        const url = list[i];
        const u = new URL(url);
        let entry = pages.find((p) => p.url === url);
        if (!entry) {
          entry = { url, path: u.pathname + u.search, title: "", key: i === 0 || KEY_PAGE.test(u.pathname), viewports: {} };
          pages.push(entry);
        }
        log(`${viewport}: ${entry.path} (${i + 1} of ${list.length})`);
        const consoleErrors: string[] = [];
        blocked.count = 0;
        const failedImages = new Map<string, number>();
        // Where an error came from (script file and line), for errors that carry no text
        const whereFrom = (url: string | undefined, line: number | undefined) => {
          if (!url) return "";
          let file = url;
          try {
            const u = new URL(url);
            file = u.host === new URL(url).host ? u.pathname : `${u.host}${u.pathname}`;
          } catch {
            // keep the url as it is
          }
          return ` (from ${file.slice(0, 120)}${line ? ` line ${line}` : ""})`;
        };
        // "Error: " or "" says nothing: name what logged it instead
        const describe = (text: string, from: string) => (text.replace(/^(Uncaught )?(Error:?)?\s*$/i, "").trim() ? `${text.trim()}${from}` : `a script reported an error without a message${from}`);
        const onConsole = (msg: { type(): string; text(): string; location(): { url: string; lineNumber: number } }) => {
          // "Failed to load resource" is a broken image or link, reported as one already
          if (msg.type() !== "error" || /ERR_BLOCKED_BY_CLIENT|net::ERR_FAILED|Failed to load resource/.test(msg.text())) return;
          const loc = msg.location();
          const blank = !msg.text().replace(/^(Uncaught )?(Error:?)?\s*$/i, "").trim();
          consoleErrors.push(describe(msg.text(), blank ? whereFrom(loc?.url, loc?.lineNumber) : ""));
        };
        const onPageError = (err: Error) => {
          const frame = (err.stack ?? "").split("\n").find((l) => /\bat\b.*:\d+:\d+/.test(l)) ?? "";
          const m = frame.match(/(https?:\/\/[^\s)]+?):(\d+):\d+/);
          const blank = !err.message.trim();
          consoleErrors.push(describe(err.message || err.name, blank && m ? whereFrom(m[1], Number(m[2])) : ""));
        };
        const onResponse = (res: { status(): number; url(): string; request(): { resourceType(): string } }) => {
          if (res.request().resourceType() === "image" && res.status() >= 400) failedImages.set(res.url().slice(0, 200), res.status());
        };
        page.on("console", onConsole);
        page.on("pageerror", onPageError);
        page.on("response", onResponse);
        try {
          const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: PAGE_TIMEOUT_MS });
          await page.waitForLoadState("load", { timeout: 10_000 }).catch(() => {});
          await page.waitForTimeout(1200);
          // Chrome's own error page instead of the website's: the page didn't open
          if (page.url().startsWith("chrome-error:")) throw new Error("the page didn't open (Chrome showed its error page)");
          const checks = (await page.evaluate(
            `${PAGE_CHECKS_SCRIPT}(${viewport === "mobile"}, ${VIEWPORT_CONFIGS[viewport].viewport.width})`
          )) as PageChecks;
          entry.title ||= checks.title;
          const findings = findingsOf(checks, websiteErrors(consoleErrors, blocked.count), failedImages, viewport === "mobile");
          if (response && response.status() >= 400) {
            findings.unshift({ kind: "broken-link", text: `The page ${entry.path} itself answers ${response.status()}`, key: `status|${entry.path}` });
          }
          for (const href of checks.links) {
            const any = sameSite(href, start);
            if (any) addFound(any, "links");
            const clean = samePage(href, start);
            if (!clean) continue;
            if (!linksToCheck.has(clean)) linksToCheck.set(clean, new Set());
            linksToCheck.get(clean)!.add(entry.path);
          }
          const shot = path.join(opts.screenshotDir, `${String(i + 1).padStart(2, "0")}-${viewport}.png`);
          const saved = await page
            .screenshot({ path: shot, timeout: 15_000, ...(await privacyScreenshotOptions(page)) })
            .then(() => shot, () => null);
          entry.viewports[viewport] = { ok: true, error: null, findings, screenshot: saved, ai: "skipped" };
          const hash = createHash("sha256").update(`${viewport}|${checks.contentKey}`).digest("hex").slice(0, 32);
          if (saved && (entry.key || findings.length > 0)) pending.push({ page: entry, viewport, shot: saved, hash, score: (entry.key ? 100 : 0) + findings.length });
        } catch (err) {
          entry.viewports[viewport] = { ok: false, error: String(err instanceof Error ? err.message : err).slice(0, 200), findings: [], screenshot: null, ai: "skipped" };
        } finally {
          page.off("console", onConsole);
          page.off("pageerror", onPageError);
          page.off("response", onResponse);
        }
      }
      await context.close();
    };
    const checkAll = async (from: number) => {
      if (opts.oneAtATime) for (const viewport of VIEWPORTS) await checkDevice(viewport, from);
      else await Promise.all(VIEWPORTS.map((v) => checkDevice(v, from)));
    };
    await checkAll(0);
    // No sitemap: pages whose links only showed up once the pages had fully loaded
    // (a script adds them, often in the footer: privacy, terms) are checked too, while
    // under the page limit
    if (source === "links" && list.length < maxPages && !stop()) {
      const have = new Set(list.map(pageKey));
      const more: string[] = [];
      for (const u of found.keys()) {
        const clean = samePage(u, start);
        if (!clean || have.has(pageKey(clean))) continue;
        have.add(pageKey(clean));
        more.push(clean);
      }
      const extra = more.slice(0, maxPages - list.length);
      if (extra.length) {
        const from = list.length;
        list.push(...extra);
        log(`Also checking ${extra.length} page${extra.length === 1 ? "" : "s"} linked once the pages had loaded...`);
        await checkAll(from);
      }
    }

    // 3. Broken internal links, each checked once
    const links = [...linksToCheck.keys()].slice(0, MAX_LINK_CHECKS);
    if (links.length && !stop()) {
      log(`Checking ${links.length} links to this website's own pages...`);
      for (let i = 0; i < links.length && !stop(); i += 4) {
        const batch = links.slice(i, i + 4);
        const statuses = await Promise.all(batch.map(linkStatus));
        batch.forEach((link, j) => {
          const s = statuses[j];
          linkStatuses.set(link, s);
          if (typeof s === "number" && s < 400) return;
          const linkPath = new URL(link).pathname;
          for (const onPath of linksToCheck.get(link)!) {
            const entry = pages.find((p) => p.path === onPath);
            const target = entry?.viewports.desktop ?? entry?.viewports.mobile;
            target?.findings.push({ kind: "broken-link", text: `Broken link to ${linkPath} (${s})`, key: `link|${linkPath}` });
          }
        });
      }
    }

    // 4. The AI review: key pages and flagged pages, cached by content, within budget
    // (same score: in page order, so which ones fit the budget doesn't change by chance)
    pending.sort((a, b) => b.score - a.score || a.shot.localeCompare(b.shot));
    let budget = MAX_AI_REVIEWS;
    // Pages with the same content share one review, also while it is still running
    const running = new Map<string, Promise<string[]>>();
    const reviewOne = async (p: (typeof pending)[number]) => {
      const vr = p.page.viewports[p.viewport]!;
      const cached = cache[p.hash]?.issues ?? running.get(p.hash);
      let issues: string[];
      if (cached) {
        issues = await cached;
        vr.ai = "cached";
        aiReviews.cached++;
      } else if (budget > 0) {
        budget--;
        log(`AI design review: ${p.page.path} (${p.viewport})`);
        const review = checkUiIssues(p.shot, p.viewport, log);
        running.set(p.hash, review);
        issues = await review;
        cache[p.hash] = { issues, at: new Date().toISOString() };
        vr.ai = "reviewed";
        aiReviews.reviewed++;
      } else {
        vr.ai = "budget";
        aiReviews.skipped++;
        return;
      }
      for (const issue of issues) vr.findings.push({ kind: "ai", text: issue, key: `ai|${issue.toLowerCase().slice(0, 80)}` });
    };
    const queue = [...pending];
    await Promise.all(
      Array.from({ length: AI_REVIEWS_AT_ONCE }, async () => {
        for (let p = queue.shift(); p && !stop(); p = queue.shift()) await reviewOne(p);
      })
    );
    writeCache(cache);
  } finally {
    await browser.close().catch(() => {});
  }

  // Same problem on several pages: one line, with every page it's on
  const byKey = new Map<string, RepeatedProblem>();
  const counts = { overflow: 0, "small-tap": 0, "small-text": 0, "clipped-text": 0, overlap: 0, "broken-image": 0, "console-error": 0, "broken-link": 0, ai: 0 } as Record<ProblemKind, number>;
  for (const p of pages) {
    for (const [viewport, vr] of Object.entries(p.viewports) as [ViewportName, PageViewportResult][]) {
      for (const f of vr.findings) {
        counts[f.kind]++;
        const rp = byKey.get(f.key) ?? { key: f.key, kind: f.kind, code: DESIGN_CODE[f.kind] ?? "DESIGN_AI_NOTE", text: f.text, pages: [], screenshot: vr.screenshot };
        rp.pages.push({ path: p.path, viewport });
        byKey.set(f.key, rp);
      }
    }
  }
  const problems = [...byKey.values()].sort((a, b) => b.pages.length - a.pages.length);
  const coverage = buildCoverage({ found, checkedList: list, pages, maxPages, source, stopped: stop(), linkStatuses });

  return {
    site: bareHost(start.hostname),
    startUrl,
    startedAt,
    finishedAt: new Date().toISOString(),
    source,
    maxPages,
    pages,
    problems,
    counts,
    aiReviews,
    stopped: stop(),
    coverage,
    coverageCounts: coverageCounts(coverage),
  };
}

// ---------------------------------------------------------------------------
// 5. The "pages checked" list: every page found, checked or not, and why not
// ---------------------------------------------------------------------------
export interface CoverageInput {
  found: Map<string, Set<CoverageSource>>;
  /** The pages the check set out to open, in order */
  checkedList: string[];
  pages: SitePageResult[];
  maxPages: number;
  /** Where the page list came from */
  source: CoverageSource;
  stopped: boolean;
  /** Link check answers (status code, or an error) for links that were checked */
  linkStatuses: Map<string, number | string>;
}

const pathOf = (url: string) => {
  try {
    const u = new URL(url);
    return u.pathname + u.search;
  } catch {
    return url;
  }
};

/** Why a page of the website that is not a file was not opened. */
function whyNotOpened(input: CoverageInput, from: CoverageSource[]): string {
  if (input.stopped) return "the check was stopped before this page";
  if (input.checkedList.length >= input.maxPages) return `over the page limit (${input.maxPages} pages per check)`;
  if (input.source === "sitemap" && !from.includes("sitemap")) return "found as a link on a checked page, but not listed in sitemap.xml, so the check didn't open it";
  return "found as a link, but the check didn't reach it";
}

/** Pure: builds the list. Checked pages first (in the order opened), then failed, then not checked by path. */
export function buildCoverage(input: CoverageInput): CoverageRow[] {
  const rows: CoverageRow[] = [];
  const seen = new Set<string>();
  const foundIn = (url: string): CoverageSource[] => [...(input.found.get(url) ?? new Set<CoverageSource>(["sitemap"]))].sort();
  for (const url of input.checkedList) {
    if (seen.has(pageKey(url))) continue;
    seen.add(pageKey(url));
    const entry = input.pages.find((p) => p.url === url);
    const views = entry ? (Object.entries(entry.viewports) as [ViewportName, PageViewportResult][]) : [];
    const row: CoverageRow = { url, path: pathOf(url), title: entry?.title ?? "", status: "checked", result: "", reason: "", foundIn: foundIn(url) };
    if (views.length === 0) {
      row.status = "not checked";
      row.reason = input.stopped ? "the check was stopped before this page" : "not reached";
    } else {
      const failed = views.filter(([, v]) => !v.ok);
      const missing = VIEWPORTS.filter((v) => !entry!.viewports[v]);
      const problems = views.reduce((n, [, v]) => n + v.findings.length, 0);
      if (failed.length) {
        row.status = "failed";
        row.result = failed.map(([d, v]) => `didn't open on ${d}: ${v.error ?? "unknown error"}`).join("; ");
      } else {
        row.result = problems === 0 ? "No problems" : `${problems} problem${problems === 1 ? "" : "s"}`;
      }
      if (missing.length && input.stopped) row.reason = `not checked on ${missing.join(" and ")}: the check was stopped`;
    }
    rows.push(row);
  }
  const rest = [...input.found.keys()].filter((u) => !seen.has(pageKey(u))).sort((a, b) => pathOf(a).localeCompare(pathOf(b)));
  for (const url of rest) {
    // The same page linked with and without a trailing slash is listed once
    if (seen.has(pageKey(url))) continue;
    seen.add(pageKey(url));
    const skip = skipReason(url);
    const s = input.linkStatuses.get(url);
    const link = s === undefined ? "" : typeof s === "number" && s < 400 ? ` Its link works (${s}).` : ` Its link is broken (${s}).`;
    rows.push({
      url,
      path: pathOf(url),
      title: "",
      status: "not checked",
      result: "",
      reason: skip ?? `${whyNotOpened(input, foundIn(url))}.${link}`,
      foundIn: foundIn(url),
    });
  }
  // Failed pages after checked ones, so the top of the list reads well
  const rank: Record<CoverageStatus, number> = { checked: 0, failed: 1, "not checked": 2 };
  return rows.map((r, i) => ({ r, i })).sort((a, b) => rank[a.r.status] - rank[b.r.status] || a.i - b.i).map((x) => x.r);
}

export function coverageCounts(rows: CoverageRow[]): CoverageCounts {
  return {
    found: rows.length,
    checked: rows.filter((r) => r.status === "checked").length,
    failed: rows.filter((r) => r.status === "failed").length,
    notChecked: rows.filter((r) => r.status === "not checked").length,
  };
}
