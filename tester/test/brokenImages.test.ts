/**
 * Broken images and links on the quote form's steps (src/brokenImages.ts, src/brokenLinks.ts),
 * on a dummy page.
 *
 *   npx tsx test/brokenImages.test.ts
 *
 * The website (127.0.0.1:5730) shows a good picture, a missing one, an empty upload
 * preview and a broken tracking pixel. Another website (localhost:5731) has a picture
 * that answers 404 and one the tester blocks. Nothing leaves this PC.
 */
import http from "node:http";
import { chromium } from "playwright";
import { pickBrokenImages, readBrokenImages, watchImages } from "../src/brokenImages";
import { readBrokenLinks } from "../src/brokenLinks";
import { isBrokenLink } from "../src/linkCheck";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`);
}

// A real 1x1 PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const SITE = 5730;
const OTHER = 5731;

const page = `<!doctype html><html><body>
  <h1>Which boiler?</h1>
  <img src="/good.png" width="80" height="80" alt="good">
  <img src="/missing.png" width="80" height="80" alt="missing">
  <img src="" width="80" height="80" id="photo-preview">
  <img src="/pixel-gone.gif" width="1" height="1">
  <img src="/hidden-gone.png" width="80" height="80" style="display:none">
  <img src="http://localhost:${OTHER}/gone.png" width="80" height="80" alt="other 404">
  <img src="http://localhost:${OTHER}/blocked.png" width="80" height="80" alt="blocked by the tester">
  <p><a href="/good.png">Good page</a> <a href="/old-prices">Our prices</a> <a href="/broken-server">Finance</a>
  <a href="http://localhost:${OTHER}/gone">Partner</a> <a href="http://localhost:${OTHER}/members">Facebook</a>
  <a href="mailto:x@y.test">Email us</a> <a href="#top">Back to top</a> <a href="/hidden-gone" style="display:none">Hidden</a></p>
</body></html>`;

const site = http.createServer((req, res) => {
  if (req.url === "/") return res.writeHead(200, { "content-type": "text/html" }).end(page);
  if (req.url === "/good.png") return res.writeHead(200, { "content-type": "image/png" }).end(PNG);
  if (req.url === "/broken-server") return res.writeHead(500).end("error");
  res.writeHead(404).end("not found");
});
// Another website: refuses the tester on /members (like social media), the rest is gone
const other = http.createServer((req, res) => res.writeHead(req.url === "/members" ? 403 : 404).end("no"));
// Closes a test server completely before the test ends (exiting while it is still
// closing crashes Node on Windows)
const shut = (s: http.Server) => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); });
const listen = (s: http.Server, port: number) => new Promise<void>((r) => s.listen(port, "127.0.0.1", () => r()));

async function main() {
  // The rules on their own
  const seen = [
    { src: "https://site.test/a.png", width: 80, height: 80 },
    { src: "https://site.test/a.png", width: 80, height: 80 },
    { src: "https://site.test/pixel.gif", width: 1, height: 1 },
    { src: "https://cdn.other.test/b.png", width: 80, height: 80 },
    { src: "https://cdn.other.test/c.png", width: 80, height: 80 },
  ];
  const picked = pickBrokenImages(seen, "https://www.site.test/quote", new Map([["https://cdn.other.test/c.png", 404]]));
  check("the website's own missing image counts, once", picked.filter((p) => p.src === "https://site.test/a.png").length === 1);
  check("a tracking pixel doesn't count", !picked.some((p) => /pixel/.test(p.src)));
  check("another website's image counts only when it answered an error", picked.some((p) => p.src.endsWith("/c.png") && p.status === 404) && !picked.some((p) => p.src.endsWith("/b.png")));

  // On a real page
  await Promise.all([listen(site, SITE), listen(other, OTHER)]);
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage();
    // Like the tester blocking tracking and adverts
    await p.route("**/blocked.png", (r) => r.abort());
    watchImages(p);
    await p.goto(`http://127.0.0.1:${SITE}/`, { waitUntil: "load" });
    const broken = await readBrokenImages(p);
    const names = broken.map((b) => new URL(b.src).pathname);
    check("the missing picture is found, with its 404", broken.some((b) => b.src.endsWith("/missing.png") && b.status === 404), JSON.stringify(broken));
    check("the other website's 404 picture is found", names.includes("/gone.png"));
    check("a good picture is fine", !names.includes("/good.png"));
    check("an empty upload preview is fine", !broken.some((b) => b.src === `http://127.0.0.1:${SITE}/`));
    check("a tracking pixel and a hidden image are left out", !names.includes("/pixel-gone.gif") && !names.includes("/hidden-gone.png"));
    check("an image the tester blocked isn't blamed on the website", !names.includes("/blocked.png"));
    check("exactly those two", broken.length === 2, names.join(" "));

    // Links
    const links = await readBrokenLinks(p);
    const linkNames = links.map((l) => `${l.text}=${l.status}`);
    check("a link to a page that doesn't exist is broken", links.some((l) => l.text === "Our prices" && l.status === 404), linkNames.join(" "));
    check("a link to a server error is broken", links.some((l) => l.text === "Finance" && l.status === 500));
    check("another website's missing page is broken", links.some((l) => l.text === "Partner" && l.status === 404));
    check("a website refusing the tester (403) is not called broken", !links.some((l) => l.text === "Facebook"));
    check("working, email, #section and hidden links are left out", !links.some((l) => /Good page|Email us|Back to top|Hidden/.test(l.text)));
    check("each broken link can be found again for its picture", links.every((l) => typeof l.mark === "number"));
    let asked = 0;
    await readBrokenLinks(p, async (u) => (asked++, u.includes("old-prices") ? 404 : 200));
    check("each address is checked once per test", asked === 0, `asked again ${asked} time(s)`);
    check("rules: 404, 410 and 500+ are broken; 403 and 429 are not", isBrokenLink(404, false) && isBrokenLink(410, true) && isBrokenLink(503, false) && !isBrokenLink(403, true) && !isBrokenLink(429, false) && !isBrokenLink(200, true));
    check("rules: no answer counts only for the website's own links", isBrokenLink("fetch failed", true) && !isBrokenLink("fetch failed", false));
  } finally {
    await browser.close();
    await Promise.all([shut(site), shut(other)]);
  }
  console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exitCode = failures ? 1 : 0;
}
main().catch((e) => {
  console.error("crashed", e);
  process.exit(1);
});
