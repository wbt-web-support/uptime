/**
 * Pricing and conditions check (src/pricing.ts).
 *
 *   npx tsx test/pricing.test.ts
 *
 * Part 1 - the checks themselves, with made-up runs: a wrong price fails, tolerance and
 * format, disqualify cases, "not tested" when safe mode stops before the price, the
 * sanity notes (£0, £NaN, a total that isn't the sum, a price going down after adding
 * an option, different prices for the same answers), and which rules file is used.
 *
 * Part 2 - real walks over a dummy priced funnel (port 5720) with a fake AI (port 5721)
 * and a rules file in a temporary folder. The funnel shows its price BEFORE the contact
 * details, so safe mode still sees it. Nothing leaves this PC and nothing is submitted.
 */
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const FUNNEL = 5720;
const AI = 5721;
const data = fs.mkdtempSync(path.join(os.tmpdir(), "pricing-"));
const rulesDir = path.join(data, "rules");
fs.mkdirSync(rulesDir);
Object.assign(process.env, {
  DATA_DIR: data,
  OPENAI_API_KEY: "test",
  OPENAI_BASE_URL: `http://127.0.0.1:${AI}`,
  WBT_HEADLESS: process.env.WBT_HEADLESS ?? "true",
  WBT_OTP_NUMBERS: "",
  WBT_PRICING_RULES_DIR: rulesDir,
  WBT_ALLOW_LIVE_SUBMIT: "", // safe mode
  WBT_QA_SECRET: "",
});

const say = (...args: unknown[]) => process.stdout.write(args.join(" ") + "\n");
let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`);
}

// Nothing may leave this PC
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init: any) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.startsWith("http://127.0.0.1")) throw new Error(`test: a call tried to leave this PC: ${url}`);
  return realFetch(input, init);
}) as typeof fetch;

// ---------------------------------------------------------------- dummy priced funnel
// "wrong": the site adds up badly (total £2,500 instead of £2,250)
let priceMode: "right" | "wrong" = "right";
const submitted: string[] = []; // anything posted to the funnel's API (must stay empty)

const page = (title: string, body: string) =>
  `<!doctype html><html><head><title>${title}</title></head><body style="font:20px sans-serif;margin:40px">${body}</body></html>`;
const options = (id: string, items: [string, string][]) =>
  `<h2 id="${id}">${id}?</h2>` + items.map(([label, next]) => `<button class="opt" onclick="location='${next}'">${label}</button> `).join("");

const funnelServer = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const url = new URL(req.url!, `http://127.0.0.1:${FUNNEL}`);
    if (req.method !== "GET" && req.method !== "HEAD") {
      submitted.push(`${req.method} ${url.pathname} ${body}`);
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
      return;
    }
    const html = (title: string, b: string) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(page(title, b));
    };
    const p = url.pathname.replace(/^\/funnel\/?/, "");
    if (p === "") return html("Boiler quote", options("Fuel", [["Gas", "/funnel/extras"], ["Oil", "/funnel/sorry"]]));
    if (p === "extras") return html("Extras", options("Add a magnetic filter", [["Yes, add a filter", "/funnel/price?filter=1"], ["No thanks", "/funnel/price"]]));
    if (p === "sorry") return html("Sorry", `<h1 id="sorry">Sorry, we can't help with oil boilers</h1><p>We only fit gas boilers.</p>`);
    if (p === "price") {
      const filter = url.searchParams.get("filter") === "1";
      const total = filter ? (priceMode === "right" ? "£2,250" : "£2,500") : "£2,000";
      return html(
        "Your price",
        `<h1 id="price">Your fixed price</h1>
         <p>Boiler: £2,000</p>${filter ? "<p>Magnetic filter: £250</p>" : ""}
         <p>Total: ${total}</p>
         <button id="next" onclick="location='/funnel/details'">Continue</button>`
      );
    }
    if (p === "details") {
      return html(
        "Details",
        `<h2>Your details</h2><input id="email" type="email" placeholder="Email"><input id="phone" type="tel" placeholder="Phone">
         <button id="send" onclick="fetch('/api/save-quotes',{method:'POST',body:'lead'}).then(function(){location='/funnel/thanks'})">Get my quote</button>`
      );
    }
    if (p === "thanks") return html("Thanks", `<h1 id="thanks">Thank you for your quote request</h1>`);
    res.writeHead(404);
    res.end();
  });
});

// ---------------------------------------------------------------- fake AI
// Clicks the answers of the current plan, in order; never decides about prices.
let plan: string[] = [];
const aiServer = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const reply = (o: object) =>
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reasoning: "dummy", actions: [], ...o }) } }] }));
    const msg = JSON.parse(raw).messages?.at(-1)?.content;
    const text = typeof msg === "string" ? msg : JSON.stringify(msg ?? "");
    if (!text.startsWith("Current step frames")) return reply({ issues: [], buttons: [] });
    const htmlPart = text.split("ANSWER CHOICE")[0];
    const has = (id: string) => htmlPart.includes(`id="${id}"`) || htmlPart.includes(`id=\\"${id}\\"`);
    if (has("thanks")) return reply({ isComplete: true });
    if (has("sorry")) return reply({ isBlocked: true, reasoning: "The site says it can't help with these answers" });
    if (has("price")) return reply({ actions: [{ type: "click", selector: "#next", frame: 0 }] });
    if (htmlPart.includes("Your details")) {
      return reply({
        actions: [
          { type: "fill", selector: "#email", value: "test@example.test", frame: 0 },
          { type: "fill", selector: "#phone", value: "+447700900001", frame: 0 },
          { type: "click", selector: "#send", frame: 0 },
        ],
      });
    }
    const answer = has("Fuel") ? plan[0] : plan[1];
    reply({ actions: [{ type: "click", selector: `button:has-text('${answer}')`, frame: 0 }] });
  });
});

const listen = (s: http.Server, port: number) => new Promise<void>((r) => s.listen(port, "127.0.0.1", () => r()));

// ---------------------------------------------------------------- made-up runs
const prices = (...items: [string, string][]) => ({
  prices: items.map(([text, context]) => {
    const raw = text.replace(/^£\s*/, "");
    return { text, value: /^(NaN|undefined|null)?$/i.test(raw) ? null : Number(raw.replace(/,/g, "")), context };
  }),
  heading: "",
  text: items.map((i) => i[1]).join(" "),
});

async function main() {
  const pricing = await import("../src/pricing");
  type Rules = import("../src/pricing").PricingRules;
  type Run = import("../src/pricing").RunForPricing;

  say("\n## Part 1: the checks");
  check("parsePrice reads £1,250.50", pricing.parsePrice("1,250.50") === 1250.5);
  check("parsePrice: £NaN is broken", pricing.parsePrice("NaN") === null && pricing.parsePrice("") === null);
  check("format £1,250 accepted", pricing.formatMatches("£1,250", "£1,250"));
  check("format £1250 rejected (no comma)", !pricing.formatMatches("£1250", "£1,250"));
  check("format £1,250.00 rejected (pence not expected)", !pricing.formatMatches("£1,250.00", "£1,250"));

  const rules: Rules = {
    funnel: "Test boiler",
    match: "127.0.0.1/funnel",
    defaults: { tolerance: 0, format: "£1,250", priceLabel: "total" },
    paths: [{ name: "Gas + filter", answers: ["Gas", "Yes"], expect: { price: 2250, ending: "results" } }],
    disqualify: [{ name: "Oil", answers: ["Oil"], expect: { ending: "disqualified", endingText: "can't help" } }],
  };
  const run = (over: Partial<Run>): Run => ({
    completed: true,
    failure: null,
    answers: ["Gas", "Yes, add a filter"],
    answerSteps: [
      { step: 1, label: "Gas" },
      { step: 2, label: "Yes, add a filter" },
    ],
    steps: [
      { stepNumber: 1, url: "/", prices: prices() },
      { stepNumber: 2, url: "/extras", prices: prices() },
      { stepNumber: 3, url: "/price", prices: prices(["£2,000", "Boiler: £2,000"], ["£250", "Filter: £250"], ["£2,250", "Total: £2,250"]) },
    ],
    ...over,
  });
  const [gas] = rules.paths;
  const [oil] = rules.disqualify!;

  const pass = pricing.checkPath(rules, gas, "path", run({}));
  check("right price passes", pass.verdict === "pass", `${pass.expected} | ${pass.actual}`);

  const wrongSteps = run({}).steps.slice(0, 2).concat([{ stepNumber: 3, url: "/price", prices: prices(["£2,000", "Boiler: £2,000"], ["£250", "Filter: £250"], ["£2,500", "Total: £2,500"]) }]);
  const wrong = pricing.checkPath(rules, gas, "path", run({ steps: wrongSteps }));
  check("wrong price FAILS with expected vs actual", wrong.verdict === "fail" && /£2,250/.test(wrong.expected) && /£2,500/.test(wrong.actual), wrong.notes.join("; "));

  const tolerant = pricing.checkPath({ ...rules, defaults: { ...rules.defaults, tolerance: 300 } }, gas, "path", run({ steps: wrongSteps }));
  check("within tolerance passes", tolerant.verdict === "pass", tolerant.notes.join("; "));

  const noComma = run({}).steps.slice(0, 2).concat([{ stepNumber: 3, url: "/price", prices: prices(["£2250", "Total: £2250"]) }]);
  const badFormat = pricing.checkPath(rules, gas, "path", run({ steps: noComma }));
  check("wrong format (£2250) fails", badFormat.verdict === "fail" && /written like/.test(badFormat.notes.join(" ")));

  const safe = pricing.checkPath(rules, gas, "path", run({ completed: false, failure: "Stopped before submit (safe mode)", steps: run({}).steps.slice(0, 2) }));
  check("price after the submit is 'not tested' in safe mode", safe.verdict === "not tested", safe.notes.join("; "));

  const other = pricing.checkPath(rules, gas, "path", run({ answers: ["Oil"] }));
  check("answers not followed: 'not tested'", other.verdict === "not tested");

  const sorry = { stepNumber: 2, url: "/sorry", prices: { prices: [], heading: "Sorry, we can't help with oil boilers", text: "" } };
  const dq = pricing.checkPath(rules, oil, "disqualify", run({ completed: false, failure: "blocked", answers: ["Oil"], steps: [sorry] }));
  check("disqualify case passes when the message is shown", dq.verdict === "pass", dq.notes.join("; "));
  const dqFail = pricing.checkPath(rules, oil, "disqualify", run({ answers: ["Oil"] }));
  check("disqualify case fails when a quote is given", dqFail.verdict === "fail");

  // Sanity checks (no rules for this URL)
  const sanity = (steps: Run["steps"], answerSteps = run({}).answerSteps) =>
    pricing.checkPricing("http://no-rules.test/", run({ steps, answerSteps })).notes.map((n) => `${n.kind}:${n.severity}`);
  check("£0 is Suspicious", sanity([{ stepNumber: 3, url: "/", prices: prices(["£0", "Total: £0"]) }]).includes("zero:suspicious"));
  check("£NaN is Suspicious", sanity([{ stepNumber: 3, url: "/", prices: prices(["£NaN", "Total: £NaN"]) }]).includes("broken:suspicious"));
  check("£ with no number is Suspicious", sanity([{ stepNumber: 3, url: "/", prices: prices(["£", "Price: £"]) }]).includes("broken:suspicious"));
  check("total not the sum is Suspicious", sanity(wrongSteps).includes("total:suspicious"));
  const down = [
    { stepNumber: 1, url: "/", prices: prices(["£2,000", "Total: £2,000"]) },
    { stepNumber: 2, url: "/", prices: prices(["£1,800", "Total: £1,800"]) },
  ];
  check("price going down after adding an option is Suspicious", sanity(down, [{ step: 2, label: "Yes, add a filter" }]).includes("went-down:suspicious"));
  check("price going down after a plain answer is not flagged", !sanity(down, [{ step: 2, label: "Combi" }]).includes("went-down:suspicious"));
  const noRules = pricing.checkPricing("http://no-rules.test/", run({}));
  check("without rules a sane run is never a fail", noRules.status !== "fail" && noRules.rulesFile === null);
  const diff = pricing.comparePrices({ answers: ["Gas"], finalPrice: 2250, finalPriceText: "£2,250" }, { answers: ["Gas"], finalPrice: 2500, finalPriceText: "£2,500" });
  check("same answers, different prices is Suspicious", diff?.kind === "different" && diff.severity === "suspicious");
  check("different answers aren't compared", pricing.comparePrices({ answers: ["Gas"], finalPrice: 1, finalPriceText: "£1" }, { answers: ["Oil"], finalPrice: 2, finalPriceText: "£2" }) === null);

  // Which rules file is used
  fs.writeFileSync(path.join(rulesDir, "example.json"), JSON.stringify({ ...rules, example: true, match: "127.0.0.1" }));
  fs.writeFileSync(path.join(rulesDir, "pricing-rules.schema.json"), "{}");
  check("example file is never used", pricing.rulesFor(`http://127.0.0.1:${FUNNEL}/funnel/`) === null);
  fs.writeFileSync(path.join(rulesDir, "site.json"), JSON.stringify({ ...rules, funnel: "Whole site", match: "127.0.0.1" }));
  fs.writeFileSync(path.join(rulesDir, "boiler.json"), JSON.stringify(rules));
  check("most specific rules file wins", pricing.rulesFor(`http://127.0.0.1:${FUNNEL}/funnel/`)?.file === "boiler.json");
  check("a different site has no rules", pricing.rulesFor("https://other-site.test/funnel/") === null);
  fs.unlinkSync(path.join(rulesDir, "site.json"));

  // ------------------------------------------------------------ Part 2: real walks
  say("\n## Part 2: walks over a dummy priced funnel (safe mode)");
  await Promise.all([listen(funnelServer, FUNNEL), listen(aiServer, AI)]);
  const walker = await import("../src/aiWalker");
  const walk = async (name: string, answers: string[], mode: "right" | "wrong") => {
    plan = answers;
    priceMode = mode;
    const progress: string[] = [];
    const started = Date.now();
    const result = await walker.walkFunnel(`http://127.0.0.1:${FUNNEL}/funnel/`, {
      screenshotDir: path.join(data, name.replace(/\W+/g, "-")),
      viewport: "desktop",
      testFinalActions: false,
      followPath: answers,
      onProgress: (x: string) => progress.push(x),
    } as any);
    const p = result.pricing!;
    say(`\n${name} (${Math.round((Date.now() - started) / 1000)}s): pricing ${p.status}; price ${p.finalPriceText}; answers ${p.answers.join(" → ")}`);
    for (const n of p.notes) say(`    note: ${n.severity} - ${n.text}`);
    return { result, p, progress };
  };

  const right = await walk("right price", ["Gas", "Yes, add a filter"], "right");
  check("price read from the page", right.p.finalPriceText === "£2,250", String(right.p.finalPriceText));
  const { isIssueCode } = await import("../src/issueCatalog");
  check("rule path matched and passed", right.p.path?.name === "Gas + filter" && right.p.status === "pass", right.p.path?.verdict);
  check("safe mode: nothing submitted", submitted.length === 0, submitted.join(" | "));

  const wrongWalk = await walk("wrong price", ["Gas", "Yes, add a filter"], "wrong");
  check("wrong price FAILS the pricing check", wrongWalk.p.status === "fail");
  check("fail note says expected vs actual", wrongWalk.p.notes.some((n) => n.severity === "fail" && /£2,250/.test(n.text) && /£2,500/.test(n.text)));
  check("bad total also noted as Suspicious", wrongWalk.p.notes.some((n) => n.kind === "total"));
  check("progress log reports the failed price", wrongWalk.progress.some((x) => /Pricing check FAILED/.test(x)));
  check("every price note has a catalog explanation", wrongWalk.p.notes.length > 0 && wrongWalk.p.notes.every((n) => isIssueCode(n.code)), wrongWalk.p.notes.map((n) => n.code).join(", "));
  check("a rule mismatch is PRICE_MISMATCH", wrongWalk.p.notes.some((n) => n.code === "PRICE_MISMATCH" && n.severity === "fail"));

  const oilWalk = await walk("disqualified", ["Oil"], "right");
  check("disqualify case passes", oilWalk.p.path?.kind === "disqualify" && oilWalk.p.status === "pass", oilWalk.p.path?.notes.join("; "));
  check("still nothing submitted", submitted.length === 0);

  say("\n## API prices vs the page");
  const { extractApiPrices, compareApiToPage, firstPriceOf } = pricing;
  const apiJson = {
    success: true,
    data: [
      { id: 7, boiler_name: "Worcester Bosch 4000 30kW", boiler_cost: "2,450.00", boiler_id: 12 },
      { id: 8, product_name: "Ideal Logic Max", price: 1999, vat_rate: 20 },
      { id: 9, product_name: "Vaillant ecoTEC", total_price: 2100 },
      { id: 10, product_name: "Hidden Boiler", price: 999 },
    ],
    customer: { email: "x@y.test", phone: "0700", customer_name: "Someone", total: 5 },
  };
  const items = extractApiPrices(apiJson, "/api/get-products", 4);
  check("finds name + price pairs, numbers and numeric strings", items.length === 4 && items[0].price === 2450 && items[0].field === "boiler_cost", JSON.stringify(items.map((i) => [i.item, i.price, i.field])));
  check("skips ids, rates and objects with personal details", !items.some((i) => /vat_rate|_id/.test(i.field)) && !items.some((i) => i.price === 5));
  const stepsSeen = [
    { stepNumber: 3, url: "u", prices: { prices: [], heading: "", text: "choose your fuel" } },
    { stepNumber: 5, url: "u", prices: { prices: [{ text: "£2,450", value: 2450, context: "£2,450" }, { text: "£2,398.80", value: 2398.8, context: "£2,398.80" }, { text: "£1,850", value: 1850, context: "£1,850" }], heading: "Your boilers", text: "Worcester Bosch 4000 30kW £2,450 Ideal Logic Max £2,398.80 Vaillant ecoTEC £1,850" } },
  ];
  const suspicious = compareApiToPage(items, stepsSeen, false);
  const row = (n: string) => suspicious.rows.find((r) => r.item.startsWith(n))!;
  check("same price on the page PASSES", row("Worcester").result === "PASS" && row("Worcester").pagePrice === 2450);
  check("API price + 20% VAT on the page is SUSPICIOUS, saying so", row("Ideal").result === "SUSPICIOUS" && /VAT/.test(row("Ideal").note));
  check("a different price is SUSPICIOUS while the source is not confirmed", row("Vaillant").result === "SUSPICIOUS" && /£2,100/.test(row("Vaillant").note), row("Vaillant").note);
  check("a product the page never showed is only counted", suspicious.apiOnly === 1 && !suspicious.rows.some((r) => r.item === "Hidden Boiler"));
  const strict = compareApiToPage(items, stepsSeen, true);
  check("with the API as the correct price, a different price FAILS", strict.rows.find((r) => r.item.startsWith("Vaillant"))!.result === "FAIL");
  check("price shown before the contact details", firstPriceOf(stepsSeen, 8).step === 5 && firstPriceOf(stepsSeen, 8).beforeContact === true);
  check("price shown only after the contact details", firstPriceOf(stepsSeen, 4).beforeContact === false);
  check("no price at all", firstPriceOf([stepsSeen[0]], 3).step === null && firstPriceOf([stepsSeen[0]], 3).beforeContact === null);
  const checked = pricing.checkPricing("https://nowhere.test/f", { apiPrices: items, contactStep: 8, completed: false, failure: null, answers: [], steps: stepsSeen, answerSteps: [] });
  check("checkPricing adds the rows, the first price and the source note", (checked.rows?.length ?? 0) === 3 && checked.firstPrice?.step === 5 && /Not confirmed/.test(checked.priceSource ?? ""));
  check("API differences become API_PRICE_MISMATCH notes", checked.notes.some((n) => n.code === "API_PRICE_MISMATCH") && checked.status === "suspicious");

  funnelServer.close();
  aiServer.close();
  say(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  say("CRASHED:", err?.stack ?? err);
  process.exit(1);
});
