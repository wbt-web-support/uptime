/**
 * The landing page quote button check (checkPageUi in src/aiWalker.ts), on a dummy website.
 *
 *   npx tsx test/quoteButtons.test.ts
 *
 * Homepage (127.0.0.1:5740): a quote button that opens the quote form, one that only adds
 * "#menu-popup" to the address and opens nothing (seen on a real site), and one that moves
 * to a "#form" section further down. Service pages: /boiler-info/ links to the funnel but has
 * no quote button; /boilers/ has one. No AI, nothing leaves this PC.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

Object.assign(process.env, { OPENAI_API_KEY: "", WBT_HEADLESS: process.env.WBT_HEADLESS ?? "true" });

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`);
}

const PORT = 5740;
const html = (body: string) => `<!doctype html><html><body style="font:18px sans-serif;margin:30px">${body}</body></html>`;
const pages: Record<string, string> = {
  "/": html(`
    <nav><a href="/boiler-info/">Boiler info</a> <a href="/boilers/">Boilers</a></nav>
    <h1>New boilers</h1>
    <a class="btn" href="/boiler-quote/">Get a quote</a>
    <a class="btn" href="#menu-popup">Get a fixed price quote</a>
    <div style="height:1500px"></div>
    <a class="btn" href="#form">Get my quote online</a>
    <div style="height:1500px"></div>
    <section id="form"><h2>Your details</h2><input name="postcode"></section>
    <div style="height:600px"></div>`),
  "/boiler-info/": html(`<h1>About our boilers</h1><a href="/boiler-quote/">Learn more</a>`),
  "/boilers/": html(`<h1>Boilers</h1><a href="/boiler-quote/">Get a boiler quote</a>`),
  "/boiler-quote/": html(`<h1>Which fuel?</h1><button>Gas</button>`),
};
// Closes the test server completely before the test ends (exiting while it is still
// closing crashes Node on Windows)
const shut = (s: http.Server) => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); });
const server = http.createServer((req, res) => {
  const body = pages[(req.url ?? "/").split("?")[0]];
  if (body) res.writeHead(200, { "content-type": "text/html" }).end(body);
  else res.writeHead(404).end("not found");
});

async function main() {
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", () => r()));
  const { checkPageUi } = await import("../src/aiWalker");
  const base = `http://127.0.0.1:${PORT}`;
  const shots = fs.mkdtempSync(path.join(os.tmpdir(), "quote-buttons-"));
  try {
    for (const viewport of ["desktop", "mobile"] as const) {
      console.log(`\n## ${viewport}`);
      const r = await checkPageUi(`${base}/`, viewport, shots, () => {}, () => false, `${base}/boiler-quote/`);
      const byLabel = (re: RegExp) => r.quoteButtons.find((b) => re.test(b.label));
      const opens = byLabel(/^Get a quote$/);
      const popup = byLabel(/fixed price/i);
      const section = byLabel(/online/i);
      check("a button that opens the quote form works", !!opens?.works && /boiler-quote/.test(opens.resultingUrl), opens?.outcome);
      check("a button that only adds #menu-popup and opens nothing is NOT working", !!popup && !popup.works && /nothing opened/.test(popup.outcome), popup?.outcome);
      check("the button that doesn't work has a picture with a red box", !!popup?.picture && fs.existsSync(popup.picture) && !!popup.box && popup.box.w > 0 && popup.box.h > 0, JSON.stringify(popup?.box));
      check("working buttons get no extra picture", !opens?.picture && !section?.picture);
      check("a button that moves to its #form section works", !!section?.works && /moved to the "#form" part/.test(section.outcome), section?.outcome);
      check("a service page without quote buttons is skipped for the next one", r.alsoCheckedUrl === `${base}/boilers/`, String(r.alsoCheckedUrl));
      check("the next service page's button is checked", r.quoteButtons.some((b) => /boiler quote/i.test(b.label) && b.works), r.quoteButtons.map((b) => b.label).join(" | "));
    }
  } finally {
    await shut(server);
  }
  console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exitCode = failures ? 1 : 0;
}
main().catch((e) => {
  console.error("crashed", e);
  process.exit(1);
});
