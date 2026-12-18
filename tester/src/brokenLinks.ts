/**
 * Broken links on the quote form's steps: links a visitor can see that lead to a page that
 * doesn't exist or has a server error (see isBrokenLink in linkCheck.ts for what counts).
 * Each address is checked once per test, whichever step shows it.
 */
import type { Page } from "playwright";
import { isBrokenLink, linkStatus } from "./linkCheck";

export interface LinkSeen {
  href: string;
  text: string;
  /** The link carries data-wbt-link="mark", to find it again for its picture */
  mark: number;
}

export interface BrokenLink extends LinkSeen {
  status: number | string;
}

// Checked at most this many new addresses per step, a few at a time
const MAX_NEW_PER_STEP = 25;
const AT_ONCE = 5;

// Runs in the page. A plain string on purpose (see HIDE_WEBDRIVER_SCRIPT in aiWalker.ts).
const LINKS_SCRIPT = String.raw`(function () {
  var out = [];
  var links = document.querySelectorAll("a[href]");
  for (var i = 0; i < links.length && out.length < 150; i++) {
    var a = links[i];
    a.removeAttribute("data-wbt-link");
    var raw = (a.getAttribute("href") || "").trim();
    if (!raw || raw.charAt(0) === "#" || /^(mailto|tel|sms|javascript|whatsapp):/i.test(raw)) continue;
    if (!/^https?:$/.test(a.protocol)) continue;
    var r = a.getBoundingClientRect();
    var s = getComputedStyle(a);
    if (r.width < 2 || r.height < 2 || s.visibility === "hidden" || s.display === "none" || Number(s.opacity) <= 0.05) continue;
    a.setAttribute("data-wbt-link", String(out.length));
    out.push({ href: a.href.split("#")[0].slice(0, 300), text: (a.innerText || a.getAttribute("aria-label") || a.getAttribute("title") || "").replace(/\s+/g, " ").trim().slice(0, 80), mark: out.length });
  }
  return out;
})()`;

// Not a page a visitor opens: files, admin, basket and log-out links
const NOT_A_PAGE = /\.(pdf|zip|rar|docx?|xlsx?|pptx?|mp4|mov|mp3|wav)(\?|$)|\/wp-(admin|login|json)|\/(cart|checkout|basket|my-account|logout|login)\b|add-to-cart/i;

const bareHost = (h: string) => h.replace(/^www\./, "").toLowerCase();

// Answers already known, per test (one Map per page)
const known = new WeakMap<Page, Map<string, number | string>>();

/** The broken links visible on the page now (never throws). */
export async function readBrokenLinks(page: Page, check: (url: string) => Promise<number | string> = linkStatus): Promise<BrokenLink[]> {
  const seen = ((await page.evaluate(LINKS_SCRIPT).catch(() => [])) as LinkSeen[]) ?? [];
  if (!known.has(page)) known.set(page, new Map());
  const cache = known.get(page)!;
  let siteHost = "";
  try {
    siteHost = bareHost(new URL(page.url()).hostname);
  } catch {
    // no host: every link counts as another website's
  }
  const here = page.url().split("#")[0];
  const links = seen.filter((l) => l.href !== here && !NOT_A_PAGE.test(l.href));
  const fresh = [...new Set(links.map((l) => l.href))].filter((u) => !cache.has(u)).slice(0, MAX_NEW_PER_STEP);
  for (let i = 0; i < fresh.length; i += AT_ONCE) {
    const batch = fresh.slice(i, i + AT_ONCE);
    const answers = await Promise.all(batch.map((u) => check(u).catch(() => "no answer" as const)));
    batch.forEach((u, k) => cache.set(u, answers[k]));
  }
  const out: BrokenLink[] = [];
  for (const l of links) {
    const status = cache.get(l.href);
    if (status === undefined || out.some((o) => o.href === l.href)) continue;
    let sameSite = false;
    try {
      sameSite = bareHost(new URL(l.href).hostname) === siteHost;
    } catch {
      continue;
    }
    if (isBrokenLink(status, sameSite)) out.push({ ...l, status });
  }
  return out;
}
