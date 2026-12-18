/**
 * Broken images on the quote form's steps: images a visitor would see that don't load.
 *
 * Not counted, so the website isn't blamed for things that aren't broken:
 *  - an empty src (a photo-upload preview waiting for a picture)
 *  - tiny or hidden images (tracking pixels)
 *  - an image on another website that never answered: the tester blocks tracking and
 *    advert requests, so only an image whose server really answered with an error counts
 */
import type { Page } from "playwright";

export interface ImageSeen {
  src: string;
  width: number;
  height: number;
  /** The image carries data-wbt-img="mark", to find it again for its picture */
  mark?: number;
}

export interface BrokenImage {
  src: string;
  status: number | null;
  mark?: number;
}

// Runs in the page. A plain string on purpose (see HIDE_WEBDRIVER_SCRIPT in aiWalker.ts).
const BROKEN_IMAGES_SCRIPT = String.raw`(function () {
  var out = [];
  var imgs = document.images;
  for (var i = 0; i < imgs.length && out.length < 20; i++) {
    var im = imgs[i];
    im.removeAttribute("data-wbt-img");
    var given = (im.getAttribute("src") || "").trim();
    if (!im.currentSrc && (given === "" || given === "#")) continue;
    var src = im.currentSrc || im.src;
    if (!src || src.indexOf("data:") === 0 || !im.complete || im.naturalWidth > 0) continue;
    var r = im.getBoundingClientRect();
    var s = getComputedStyle(im);
    if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) <= 0.05) continue;
    im.setAttribute("data-wbt-img", String(i));
    out.push({ src: src.slice(0, 300), width: Math.round(r.width), height: Math.round(r.height), mark: i });
  }
  return out;
})()`;

const bareHost = (h: string) => h.replace(/^www\./, "").toLowerCase();

/** Pure: which of the images seen count as broken (see the rules at the top). */
export function pickBrokenImages(seen: ImageSeen[], pageUrl: string, errors: Map<string, number>): BrokenImage[] {
  let siteHost = "";
  try {
    siteHost = bareHost(new URL(pageUrl).hostname);
  } catch {
    // no host: only images with an error answer count
  }
  const out: BrokenImage[] = [];
  for (const im of seen) {
    if (im.width < 8 || im.height < 8) continue; // hidden, or a tracking pixel
    if (out.some((o) => o.src === im.src)) continue;
    const status = errors.get(im.src) ?? null;
    let host = "";
    try {
      host = bareHost(new URL(im.src).hostname);
    } catch {
      continue;
    }
    if (status === null && host !== siteHost) continue; // maybe blocked by the tester
    out.push({ src: im.src, status, ...(im.mark !== undefined ? { mark: im.mark } : {}) });
  }
  return out;
}

// Image answers with an error, per page, from the moment the walk opens it
const imageErrors = new WeakMap<Page, Map<string, number>>();

/** Call once when the page is opened: notes every image that answers with an error. */
export function watchImages(page: Page): void {
  if (imageErrors.has(page)) return;
  const errors = new Map<string, number>();
  imageErrors.set(page, errors);
  page.on("response", (response) => {
    try {
      if (response.request().resourceType() === "image" && response.status() >= 400 && errors.size < 500) errors.set(response.url().slice(0, 300), response.status());
    } catch {
      // the page closed
    }
  });
}

/** The broken images on the page now (never throws). */
export async function readBrokenImages(page: Page): Promise<BrokenImage[]> {
  const seen = (await page.evaluate(BROKEN_IMAGES_SCRIPT).catch(() => [])) as ImageSeen[];
  return pickBrokenImages(Array.isArray(seen) ? seen : [], page.url(), imageErrors.get(page) ?? new Map());
}
