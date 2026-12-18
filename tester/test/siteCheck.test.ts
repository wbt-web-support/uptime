/**
 * Whole-website design check (src/siteCheck.ts) on a dummy website.
 *
 *   npx tsx test/siteCheck.test.ts
 *
 * The dummy site (port 5710) has a sitemap and pages with planted problems: a page
 * wider than the screen, small tap targets, small text, a broken image, a console
 * error, a broken internal link, cut-off text, overlapping text, and a form that its
 * own script tries to send on load. A fake AI (port 5711) counts its reviews.
 * Nothing leaves this PC.
 */
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SITE = 5710;
const AI = 5711;
const data = fs.mkdtempSync(path.join(os.tmpdir(), "site-check-"));
Object.assign(process.env, {
  DATA_DIR: data,
  OPENAI_API_KEY: "test",
  OPENAI_BASE_URL: `http://127.0.0.1:${AI}`,
  WBT_HEADLESS: process.env.WBT_HEADLESS ?? "true",
  WBT_OTP_NUMBERS: "",
});

const posts: string[] = []; // anything other than GET/HEAD that reached the site (must stay empty)
let aiCalls = 0;

const page = (title: string, body: string) =>
  `<!doctype html><html><head><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;font:16px sans-serif">${body}</body></html>`;
const nav = `<nav><a href="/" style="font-size:12px">Home</a> <a href="/quote/">Get a quote</a> <a href="/about/">About</a> <a href="/gone/">Old page</a></nav>`;

const pages: Record<string, string> = {
  "/": page("Home", `${nav}<h1>Heating</h1><p style="font-size:18px">Welcome to our site.</p><img src="/missing.png" alt="Boiler"><img src="" width="80" height="80" id="photo-preview">`),
  "/quote/": page(
    "Quote",
    `${nav}<h1>Get a quote</h1><div style="width:1400px;background:#eee">A very wide banner</div>
     <form id="f" method="post" action="/submit"><input name="email" value="x@example.test"></form>
     <script>document.getElementById("f").submit(); fetch("/api/lead", { method: "POST", body: "x" }).catch(function () { console.error("Error loading the form: no connection"); console.error(""); });</script>`
  ),
  "/about/": page(
    "About",
    `${nav}<h1>About us</h1>
     <p style="width:120px;height:20px;overflow:hidden;white-space:nowrap">This sentence is far too long for its little box</p>
     <div style="position:relative;height:60px"><span style="position:absolute;top:0;left:0">First words here</span><span style="position:absolute;top:2px;left:4px">Second words on top</span></div>
     <script>console.error("about page script failed")</script>`
  ),
};

const site = http.createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    posts.push(`${req.method} ${req.url}`);
    res.end();
    return;
  }
  const url = req.url!.split("?")[0];
  if (url === "/sitemap.xml") {
    res.setHeader("content-type", "application/xml");
    res.end(
      `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">` +
        ["/", "/quote/", "/about/", "/brochure.pdf"].map((p) => `<url><loc>http://127.0.0.1:${SITE}${p}</loc></url>`).join("") +
        `<url><loc>https://other-site.test/page</loc></url></urlset>`
    );
    return;
  }
  if (pages[url]) {
    res.setHeader("content-type", "text/html");
    res.end(pages[url]);
    return;
  }
  res.statusCode = 404;
  res.end("not found");
});

const ai = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    aiCalls++;
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ issues: ["The 'Get a quote' link blends into the background"] }) } }] }));
  });
});

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`);
}

async function main() {
  await new Promise<void>((r) => site.listen(SITE, "127.0.0.1", () => r()));
  await new Promise<void>((r) => ai.listen(AI, "127.0.0.1", () => r()));
  const { checkWholeSite } = await import("../src/siteCheck");

  const run = () =>
    checkWholeSite(`http://127.0.0.1:${SITE}/`, { maxPages: 30, screenshotDir: path.join(data, `shots-${Date.now()}`), onProgress: () => {} });

  const first = await run();
  const kinds = (k: string) => first.problems.filter((p) => p.kind === k);
  const on = (k: string, pagePath: string, viewport?: string) =>
    first.pages.find((p) => p.path === pagePath)?.viewports[(viewport ?? "mobile") as "mobile"]?.findings.some((f) => f.kind === k) ?? false;

  console.log(`\n## first run: ${first.pages.length} pages from ${first.source}, AI reviewed ${first.aiReviews.reviewed}, cached ${first.aiReviews.cached}`);
  check("pages found from sitemap.xml", first.source === "sitemap" && first.pages.length === 3, first.pages.map((p) => p.path).join(", "));
  check("same website only, no PDF", !first.pages.some((p) => /other-site|\.pdf/.test(p.url)));
  check("every page checked on mobile and desktop", first.pages.every((p) => p.viewports.mobile?.ok && p.viewports.desktop?.ok));
  check("page wider than the screen found (quote page, mobile)", on("overflow", "/quote/"));
  check("small tap targets found on mobile", kinds("small-tap").length > 0);
  check("small text found on mobile", on("small-text", "/"));
  check("small text not checked on desktop", !on("small-text", "/", "desktop"));
  check("broken image found", on("broken-image", "/"));
  const homeImages = first.pages.find((p) => p.path === "/")?.viewports.mobile?.findings.filter((f) => f.kind === "broken-image").map((f) => f.text) ?? [];
  check("an empty photo-upload preview is not a broken image", homeImages.length === 1 && /missing\.png/.test(homeImages[0]), homeImages.join(" | "));
  check("console error found", on("console-error", "/about/"));
  check("errors caused by the check refusing a request are not blamed on the website", !on("console-error", "/quote/"), kinds("console-error").map((p) => p.text).join(" | "));
  check("broken internal link found", kinds("broken-link").some((p) => /\/gone\//.test(p.text)));
  check("cut-off text found", on("clipped-text", "/about/"));
  check("overlapping text found", on("overlap", "/about/"));
  check("same problem on several pages shown once", kinds("broken-link").filter((p) => /\/gone\//.test(p.text)).length === 1 && kinds("broken-link")[0].pages.length >= 3);
  check("the form was never sent (no POST reached the site)", posts.length === 0, posts.join(", "));
  check("screenshots saved", first.pages.every((p) => p.viewports.mobile?.screenshot && fs.existsSync(p.viewports.mobile.screenshot)));
  check("AI reviewed only key or flagged pages", first.aiReviews.reviewed > 0 && first.aiReviews.reviewed === aiCalls, `${aiCalls} AI calls`);
  check("AI notes are shown with the page", first.problems.some((p) => p.kind === "ai"));
  const { isIssueCode } = await import("../src/issueCatalog");
  check("every problem has a catalog explanation", first.problems.every((p) => isIssueCode(p.code)), first.problems.filter((p) => !isIssueCode(p.code)).map((p) => p.kind).join(", "));

  // The "pages checked" list: every page found, with a reason for the ones not opened
  const cov = first.coverage ?? [];
  const row = (p: string) => cov.find((r) => r.path === p);
  console.log("\n## pages checked");
  for (const r of cov) console.log(`   ${r.status.padEnd(11)} ${r.path} ${r.result || r.reason}`);
  check("coverage lists the 3 opened pages as checked", ["/", "/quote/", "/about/"].every((p) => row(p)?.status === "checked"));
  check("the PDF is listed as not checked, with why", row("/brochure.pdf")?.status === "not checked" && /file, not a page \(PDF\)/.test(row("/brochure.pdf")!.reason), row("/brochure.pdf")?.reason);
  check("another website's page is not listed", !cov.some((r) => r.url.includes("other-site.test")));
  check("counts add up", !!first.coverageCounts && first.coverageCounts.found === cov.length && first.coverageCounts.checked + first.coverageCounts.failed + first.coverageCounts.notChecked === cov.length);
  check("every not-checked page has a reason", cov.filter((r) => r.status === "not checked").every((r) => r.reason.length > 5));

  // buildCoverage on its own
  const { buildCoverage } = await import("../src/siteCheck");
  const base = "https://site.test";
  const found = new Map<string, Set<"sitemap" | "links">>([
    [`${base}/`, new Set(["sitemap"])],
    [`${base}/a`, new Set(["sitemap"])],
    [`${base}/b`, new Set(["sitemap"])],
    [`${base}/menu-only`, new Set(["links"])],
    [`${base}/wp-admin/`, new Set(["links"])],
    [`${base}/basket`, new Set(["links"])],
  ]);
  const vp = (ok: boolean, n = 0) => ({ ok, error: ok ? null : "timeout", findings: Array.from({ length: n }, () => ({ kind: "overflow" as const, text: "x", key: "x" })), screenshot: null, ai: "skipped" as const });
  const pagesIn = [
    { url: `${base}/`, path: "/", title: "Home", key: true, viewports: { mobile: vp(true), desktop: vp(true, 2) } },
    { url: `${base}/a`, path: "/a", title: "A", key: false, viewports: { mobile: vp(false), desktop: vp(true) } },
  ];
  const under = buildCoverage({ found, checkedList: [`${base}/`, `${base}/a`], pages: pagesIn, maxPages: 30, source: "sitemap", stopped: false, linkStatuses: new Map([[`${base}/menu-only`, 404]]) });
  const r = (p: string) => under.find((x) => x.path === p)!;
  check("a page with problems says how many", r("/").status === "checked" && r("/").result === "2 problems", r("/").result);
  check("a page that didn't open on one device is failed, with the device", r("/a").status === "failed" && /mobile: timeout/.test(r("/a").result), r("/a").result);
  check("a menu-only page says it is not in sitemap.xml, and its broken link", /not listed in sitemap\.xml/.test(r("/menu-only").reason) && /broken \(404\)/.test(r("/menu-only").reason), r("/menu-only").reason);
  check("admin and basket links say why they are never opened", /admin or login/.test(r("/wp-admin/").reason) && /basket or checkout/.test(r("/basket").reason));
  check("checked first, failed next, not checked last", under.map((x) => x.status).join() === "checked,failed,not checked,not checked,not checked,not checked", under.map((x) => x.status).join());
  const over = buildCoverage({ found, checkedList: [`${base}/`, `${base}/a`], pages: pagesIn, maxPages: 2, source: "sitemap", stopped: false, linkStatuses: new Map() });
  check("over the page limit says so, with the limit", /over the page limit \(2 pages/.test(over.find((x) => x.path === "/b")!.reason));
  const stopped = buildCoverage({ found, checkedList: [`${base}/`, `${base}/a`, `${base}/b`], pages: pagesIn, maxPages: 30, source: "sitemap", stopped: true, linkStatuses: new Map() });
  // "/solar" and "/solar/" are one page: opened once and listed once
  const { orderPages } = await import("../src/siteCheck");
  const order = orderPages(new URL(`${base}/`), [`${base}/solar`, `${base}/solar/`, `${base}/a/`, `${base}/a`, `${base}/t?x=1`, `${base}/t?x=2`], 30);
  check("a page linked with and without a trailing slash is opened once", order.length === 5 && order.includes(`${base}/solar`) && !order.includes(`${base}/solar/`), order.join(" "));
  const twin = buildCoverage({ found: new Map([...found, [`${base}/a/`, new Set<"sitemap" | "links">(["links"])]]), checkedList: [`${base}/`, `${base}/a`], pages: pagesIn, maxPages: 30, source: "sitemap", stopped: false, linkStatuses: new Map() });
  check("its twin isn't listed as not checked", twin.filter((x) => x.path.startsWith("/a")).length === 1, twin.map((x) => x.path).join(" "));
  check("a stopped check says so for the pages it never reached", /stopped/.test(stopped.find((x) => x.path === "/b")!.reason));

  const callsBefore = aiCalls;
  const second = await run();
  console.log(`\n## second run (nothing changed): AI reviewed ${second.aiReviews.reviewed}, cached ${second.aiReviews.cached}`);
  check("unchanged pages are not reviewed again (cache)", aiCalls === callsBefore && second.aiReviews.cached === first.aiReviews.reviewed);

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.log("test crashed:", err?.stack ?? err);
  process.exit(1);
});
