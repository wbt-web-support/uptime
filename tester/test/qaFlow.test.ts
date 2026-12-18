/**
 * QA test mode: a full dummy run, start to finish, with nothing leaving this PC.
 *
 *   npm run test:qa            (from the tester folder)
 *
 * It starts three small local servers:
 *   - a dummy funnel (port 5700) that asks two questions, looks up a postcode, takes
 *     the contact details, sends them to its own API, then fires tracking, a Zapier call
 *     and a dataLayer event on the thank-you page
 *   - a fake Laravel QA API on the same port (/api/qa/...), like a staging server with
 *     QA test mode on: it keeps the submitted lead and answers with the email copies
 *   - a fake AI (port 5701) that answers like the real one would
 * Twilio is faked inside this process. Any call that would leave this PC fails the test.
 *
 * Scenarios:
 *   1. guard refuses: the QA API says no (404) -> safe mode, nothing submitted
 *   2. full QA submit on "staging": real test identity typed in, emails checked,
 *      postcode answered from the saved address, tracking table, verdict
 *   3. planted leak: the page also sends the contact details to another host -> stopped, CRITICAL
 *   4. email leak: Laravel says an email went somewhere other than the QA inbox -> CRITICAL
 * And in every scenario: the secret never shows in logs, progress, the report, files
 * on disk or anything sent to the AI.
 *
 * At the end it prints the QA Test Report of scenario 2.
 */
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// ---------------------------------------------------------------- set-up
const SECRET = "Zq7TestSecret9Xk42Lm"; // dummy value, only for this test
const DOMAIN = "qa-inbox.test";
const INBOX = "qa-inbox@qa-inbox.test";
const PHONE_A = "+447000000011";
const PHONE_B = "+447000000012";
const FUNNEL = 5700;
const AI = 5701;
const OTHER = 5702; // the "somewhere else" a leaky page sends contact details to

const data = fs.mkdtempSync(path.join(os.tmpdir(), "qa-flow-"));
Object.assign(process.env, {
  DATA_DIR: data,
  OPENAI_API_KEY: "test",
  OPENAI_BASE_URL: `http://127.0.0.1:${AI}`,
  TWILIO_ACCOUNT_SID: "ACtest",
  TWILIO_AUTH_TOKEN: "test",
  WBT_OTP_NUMBERS: `${PHONE_A},${PHONE_B}`,
  WBT_HEADLESS: process.env.WBT_HEADLESS ?? "true",
  WBT_QA_SECRET: SECRET,
  WBT_QA_EMAIL_DOMAIN: DOMAIN,
  WBT_QA_API_URL: `http://127.0.0.1:${FUNNEL}`,
  WBT_QA_API_TOKEN: "test-token-123456789012345",
  WBT_QA_INBOX: INBOX,
  WBT_QA_EXTRA_HOSTS: "",
  // The dummy funnel runs on this PC: it has to be on the allowed-sites list to submit
  WBT_ALLOWED_SUBMIT_HOSTS: "127.0.0.1",
});

// Everything printed, after the same redaction the tester server installs
const printed: string[] = [];
for (const level of ["log", "info", "warn", "error"] as const) {
  console[level] = (...args: unknown[]) => printed.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
}
const say = (...args: unknown[]) => process.stdout.write(args.join(" ") + "\n");

// Twilio stand-in; nothing else may leave this PC
const sent: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init: any) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes("api.twilio.com")) {
    const to = decodeURIComponent(url.match(/To=([^&]+)/)?.[1] ?? "");
    const messages = sent.includes(to) ? [{ body: "Your code is 482913", direction: "inbound", date_sent: new Date().toUTCString() }] : [];
    return new Response(JSON.stringify({ messages }));
  }
  if (!url.startsWith("http://127.0.0.1")) throw new Error(`test: a call tried to leave this PC: ${url}`);
  return realFetch(input, init);
}) as typeof fetch;

// ---------------------------------------------------------------- fake Laravel + dummy funnel
type Mode = { qaApi: "ok" | "off"; leak: boolean; mailLeak: boolean; wrongGuess?: boolean; stripeLeak?: boolean; brokenImage?: boolean; deadEnd?: boolean };
// A made-up Stripe live secret key, planted in the funnel's script for scenario 5
const FAKE_STRIPE_KEY = "sk_live_" + "51TestOnlyNotARealKeyAbC123xyz";
let mode: Mode = { qaApi: "ok", leak: false, mailLeak: false };
let leads: string[] = []; // bodies that reached the funnel's own API (the "Laravel" lead)
let otherHost: string[] = []; // what reached the other host (must stay empty)

const page = (title: string, body: string) =>
  `<!doctype html><html><head><title>${title}</title><script>window.dataLayer=window.dataLayer||[];dataLayer.push({event:"funnel_step",step:${JSON.stringify(title)}});</script></head><body style="font:20px sans-serif;margin:40px">${body}</body></html>`;
const options = (id: string, names: string[], next: string) =>
  `<h2 id="${id}">${id}?</h2>` + names.map((n) => `<button class="opt" onclick="location='${next}'">${n}</button> `).join("");

const detailsPage = () => `
  <h2>Your details</h2>
  <div id="address">looking up the address...</div>
  <input id="email" type="email" placeholder="Email"><input id="phone" type="tel" placeholder="Phone">
  <button id="send">Get my quote</button>
  <script>
    // Postcode lookup the way the real funnels do it (JSONP to the paid service)
    window.gotAddress = function (r) { document.getElementById("address").textContent = (r.Summaries || []).map(function (s) { return s.StreetAddress; }).join(", ") || "none"; };
    var s = document.createElement("script");
    s.src = "https://services.3xsoftware.co.uk/search/bypostcode/json?postcode=SW1A1AA&callback=gotAddress";
    document.head.appendChild(s);
    document.getElementById("send").onclick = function () {
      var lead = { email: document.getElementById("email").value, phone: document.getElementById("phone").value };
      sessionStorage.phone = lead.phone; // the code page texts this number
      ${mode.leak ? `fetch("http://127.0.0.1:${OTHER}/collect", { method: "POST", body: JSON.stringify(lead) }).catch(function () {});` : ""}
      fetch("/api/save-quotes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(lead) })
        .then(function (r) { if (r.ok) location = "/funnel/otp"; });
    };
  </script>`;

const thanksPage = () => `
  <h1 id="thanks">Thank you for your quote request</h1>
  <script>
    dataLayer.push({ event: "generate_lead" });
    fetch("https://www.google-analytics.com/g/collect?v=2&tid=G-TEST&en=generate_lead", { method: "POST", mode: "no-cors" }).catch(function () {});
    fetch("https://www.facebook.com/tr?id=1&ev=Lead", { mode: "no-cors" }).catch(function () {});
    fetch("https://hooks.zapier.com/hooks/catch/1/test/", { method: "POST", body: JSON.stringify({ lead: true }) }).catch(function () {});
  </script>`;

function runIdOf(body: string): string | null {
  return body.match(new RegExp(`qa\\+${SECRET}-([a-z0-9]+)@`, "i"))?.[1] ?? null;
}

const funnelServer = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const url = new URL(req.url!, `http://127.0.0.1:${FUNNEL}`);
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const html = (title: string, b: string) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(page(title, b));
    };

    // ---- fake Laravel QA API
    if (url.pathname.startsWith("/api/qa/")) {
      if (mode.qaApi === "off" || req.headers.authorization !== `Bearer ${process.env.WBT_QA_API_TOKEN}`) return json(404, { message: "Not Found" });
      if (url.pathname === "/api/qa/status") {
        return json(200, {
          enabled: true, environment: "staging", inbox_set: true, qa_mailer_set: true, mail_from_set: true, phones_set: true,
          store_copies: true, messages_table: true, postcode_stub: true, stripe_test_key: false, require_stripe_test_key: true, cleanup_days: 30,
        });
      }
      if (url.pathname === "/api/qa/messages") {
        const run = url.searchParams.get("run");
        const lead = leads.find((l) => runIdOf(l) === run);
        if (!lead) return json(200, { run, messages: [] });
        const customerEmail = JSON.parse(lead).email;
        const base = { run_id: run, channel: "mail", reason: "test identity", request_path: "api/save-quotes", original_bcc: [], created_at: new Date().toISOString() };
        return json(200, {
          run,
          messages: [
            {
              ...base, id: 1, role: "owner", status: "sent_to_qa_inbox", sent_to: mode.mailLeak ? "owner@client-site.test" : INBOX,
              original_to: ["owner@client-site.test"], original_cc: ["admin@client-site.test"],
              subject: "New quote request - Boiler", body_text: "New lead from WBT Support. Price £2,450. View: https://client-site.test/admin/leads/1",
              body_html: `<p>New lead from WBT Support. Price £2,450.</p><a href="https://client-site.test/admin/leads/1">View</a>`,
            },
            {
              ...base, id: 2, role: "customer", status: "sent_to_qa_inbox", sent_to: INBOX,
              original_to: [customerEmail.replace(SECRET, "•••")], original_cc: [],
              subject: "Your quote from Client Heating", body_text: "Hi WBT Support, thanks for your request. https://client-site.test/quote/abc",
              body_html: `<p>Hi WBT Support, thanks for your request.</p><a href="https://client-site.test/quote/abc">Your quote</a>`,
            },
          ],
        });
      }
      return json(404, { message: "Not Found" });
    }

    // ---- the funnel's own API (the "Laravel" that saves the lead)
    if (url.pathname === "/api/save-quotes") {
      leads.push(body);
      return json(200, { success: true });
    }
    if (url.pathname === "/api/send-otp") {
      sent.push(JSON.parse(body).phone);
      return json(200, { success: true });
    }

    // ---- pages
    const p = url.pathname.replace(/^\/funnel\/?/, "");
    if (p === "app.js") {
      res.writeHead(200, { "content-type": "application/javascript" });
      res.end(`var stripeConfig = { secret: "${FAKE_STRIPE_KEY}" };`);
      return;
    }
    if (p === "") {
      return html(
        "Boiler quote",
        `<div style="height:600px">New boiler quote</div>` +
          options("fuel", ["Gas", "Oil", "Electric"], "/funnel/rooms") +
          (mode.stripeLeak ? `<script src="/funnel/app.js"></script>` : "")
      );
    }
    // "One" sends the visitor to a callback page instead of the quote (seen: EV "Over 25 metres")
    if (p === "callback/" || p === "callback") return html("Call us", `<h2>We'll call you back</h2><input id="cb-name"><button id="cb-send">Request a call</button>`);
    if (p === "rooms" && mode.deadEnd)
      return html("Rooms", `<h2 id="rooms">rooms?</h2><button class="opt" onclick="location='/funnel/callback/'">One</button> <button class="opt" onclick="location='/funnel/details'">Two</button>`);
    if (p === "rooms")
      return html("Rooms", (mode.brokenImage ? `<img src="/funnel/rooms-icon.png" width="60" height="60" alt="rooms"> <a href="/funnel/old-prices">Our prices</a>` : "") + options("rooms", ["One", "Two", "Three"], "/funnel/details"));
    if (p === "details") return html("Details", detailsPage());
    if (p === "otp") {
      return html(
        "Code",
        `<h2>Enter code</h2><input id="code"><button id="verify" onclick="if(code.value=='482913')location='/funnel/thanks'">Verify</button>
         <script>fetch("/api/send-otp",{method:"POST",body:JSON.stringify({phone:sessionStorage.phone||""})})</script>`
      );
    }
    if (p === "thanks") return html("Thanks", thanksPage());
    res.writeHead(404);
    res.end();
  });
});

const otherServer = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    otherHost.push(body);
    res.end();
  });
});

// ---------------------------------------------------------------- fake AI
const aiInputs: string[] = [];
let guessCorrected = false;
let deadEndCorrected = false;
const aiServer = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    aiInputs.push(raw);
    const reply = (o: object) =>
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reasoning: "dummy", actions: [], ...o }) } }] }));
    const msg = JSON.parse(raw).messages?.at(-1)?.content;
    const text = typeof msg === "string" ? msg : JSON.stringify(msg ?? "");
    if (!text.startsWith("Current step frames")) return reply({ issues: [], buttons: [] });
    const htmlPart = text.split("ANSWER CHOICE")[0];
    if (htmlPart.includes('id=\\"thanks\\"') || htmlPart.includes('id="thanks"')) return reply({ isComplete: true });
    if (htmlPart.includes('id="code"') || htmlPart.includes('id=\\"code\\"')) {
      return reply({ needsOtp: true, otpFrame: 0, otpFieldSelectors: ["#code"], otpSubmitSelector: "#verify" });
    }
    if (htmlPart.includes("Your details")) {
      // The AI only ever sees stand-in numbers (07700 900xxx, see phoneMask.ts)
      const phone = raw.match(/\+447700900\d{3}/)?.[0] ?? "+447700900001";
      return reply({
        actions: [
          { type: "fill", selector: "#email", value: "qa@webuildtrades.com", frame: 0 },
          { type: "fill", selector: "#phone", value: phone, frame: 0 },
          { type: "click", selector: "#send", frame: 0 },
        ],
      });
    }
    // Once, answer with a button that isn't there (as the real model did on a Solar funnel)
    if (mode.wrongGuess && htmlPart.includes("Three")) {
      if (!text.includes("do NOT exist on this page")) return reply({ actions: [{ type: "click", selector: ".card.not-sure", frame: 0 }] });
      guessCorrected = true;
    }
    const names = [...htmlPart.matchAll(/<button[^>]*>\s*(Gas|Oil|Electric|One|Two|Three)/g)].map((m) => m[1]);
    // Like the real model: picks the dead-end answer again, until told it leads out of the quote
    if (mode.deadEnd && names[0] === "One") {
      if (text.includes("leads OUT of the quote")) {
        deadEndCorrected = true;
        return reply({ actions: [{ type: "click", selector: "button:has-text('Two')", frame: 0 }] });
      }
      return reply({ actions: [{ type: "click", selector: "button:has-text('One')", frame: 0 }] });
    }
    // "check" on a card that opens the next page: seen on the heat pump landing page
    reply({ actions: [{ type: mode.wrongGuess ? "check" : "click", selector: `button:has-text('${names[0] ?? "Gas"}')`, frame: 0 }] });
  });
});

const listen = (s: http.Server, port: number) => new Promise<void>((r) => s.listen(port, "127.0.0.1", () => r()));

// ---------------------------------------------------------------- checks
let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`);
}

function filesContaining(dir: string, needle: string): string[] {
  const out: string[] = [];
  for (const name of fs.readdirSync(dir, { recursive: true }) as string[]) {
    const full = path.join(dir, name);
    if (!fs.statSync(full).isFile() || /\.(png|jpe?g|zip|webm)$/i.test(name)) continue;
    if (fs.readFileSync(full, "utf8").includes(needle)) out.push(name);
  }
  return out;
}

async function main() {
  await Promise.all([listen(funnelServer, FUNNEL), listen(aiServer, AI), listen(otherServer, OTHER)]);
  const walker = await import("../src/aiWalker");
  const identity = await import("../src/qa/identity");
  identity.installConsoleRedaction(); // exactly as server.ts does
  const phoneMask = await import("../src/phoneMask");
  const catalog = await import("../src/issueCatalog");
  identity.addConsoleFilter(phoneMask.hideNumbers);

  const run = async (name: string, m: Mode, live: boolean) => {
    mode = m;
    leads = [];
    otherHost = [];
    aiInputs.length = 0;
    const progress: string[] = [];
    process.env.WBT_ALLOW_LIVE_SUBMIT = live ? "true" : "";
    const started = Date.now();
    const result = await walker.walkFunnel(`http://127.0.0.1:${FUNNEL}/funnel/`, {
      screenshotDir: path.join(data, name.replace(/\W+/g, "-")),
      viewport: "desktop",
      testFinalActions: false,
      onProgress: (x: string) => progress.push(x),
    } as any);
    say(`\n## ${name} (${Math.round((Date.now() - started) / 1000)}s): ${result.qa?.verdict}`);
    const everything = [JSON.stringify(result), ...progress, ...printed, ...aiInputs].join("\n");
    check("secret never in the report, progress, logs or AI input", !everything.includes(SECRET));
    // Test phone numbers: never sent to the AI, never printed, and gone from what the server saves
    const tails = [PHONE_A, PHONE_B].map((n) => n.slice(-9));
    const hasNumber = (text: string) => tails.some((t) => text.replace(/\D/g, " ").split(/\s+/).some((d) => d.length >= 9 && d.endsWith(t)));
    check("test phone numbers never sent to the AI", !aiInputs.some(hasNumber));
    check("test phone numbers never printed in logs", !printed.some(hasNumber));
    check("saved report shows number labels only", !hasNumber(phoneMask.hideNumbers(JSON.stringify(result))));
    // Every issue explains itself (issueCatalog.ts)
    const unexplained = (result.qa?.issues ?? []).filter((i: any) => !catalog.isIssueCode(i.code) || !i.cause || !i.fix);
    check("every issue has a catalog explanation", unexplained.length === 0, unexplained.map((i: any) => i.code ?? i.name).join(", "));
    return { result, progress };
  };

  // 0. allowed-sites list
  {
    const config = await import("../src/qa/config");
    process.env.WBT_ALLOWED_SUBMIT_HOSTS = "funnels.webuildtrades.com";
    check("allowed: funnels.webuildtrades.com", config.isAllowedSubmitHost("https://funnels.webuildtrades.com/client/boiler/"));
    check("allowed: www. and subdomains of a listed host", config.isAllowedSubmitHost("https://www.funnels.webuildtrades.com/x") && config.isAllowedSubmitHost("https://a.funnels.webuildtrades.com/x"));
    check("not allowed: another website", !config.isAllowedSubmitHost("https://client-site.co.uk/quote"));
    check("not allowed: a look-alike host", !config.isAllowedSubmitHost("https://funnels.webuildtrades.com.evil.test/x") && !config.isAllowedSubmitHost("https://xfunnels.webuildtrades.com/x"));
    delete process.env.WBT_ALLOWED_SUBMIT_HOSTS;
    check("default list is funnels.webuildtrades.com", config.allowedSubmitHosts().join(",") === "funnels.webuildtrades.com");

    // "Allow test submits" switch on the website page
    check("a website is off until switched on", !config.isAllowedSubmitHost("https://client-site.co.uk/quote"));
    config.setSubmitSite("www.client-site.co.uk", true, "pilot");
    check("switched on: allowed (www. ignored)", config.isAllowedSubmitHost("https://client-site.co.uk/quote") && config.allowedSubmitHosts().includes("client-site.co.uk"));
    check("switched on: other websites still not allowed", !config.isAllowedSubmitHost("https://other-site.co.uk/quote"));
    config.setSubmitSite("client-site.co.uk", false);
    check("switched off again: not allowed", !config.isAllowedSubmitHost("https://client-site.co.uk/quote"));
    let refused = false;
    try {
      config.setSubmitSite("*", true);
    } catch {
      refused = true;
    }
    check("a wildcard or bad host is refused", refused && !config.allowedSubmitHosts().includes("*"));

    // Everything else set up for a QA submit, but this site is not on the list
    process.env.WBT_ALLOWED_SUBMIT_HOSTS = "funnels.webuildtrades.com";
    const { result } = await run("0 site not on the allowed-sites list", { qaApi: "ok", leak: false, mailLeak: false, brokenImage: true }, true);
    check("run stayed in safe mode", result.qa?.mode === "safe", result.qa?.mode);
    // A picture on the "rooms" step that answers 404: in the report, with its step
    const img = result.qa?.issues.find((i: any) => i.code === "FORM_BROKEN_IMAGE");
    check("a broken image in the quote form is reported, with its step", !!img && /\/rooms$/.test(result.steps.find((s: any) => s.stepNumber === img.step)?.url ?? "") && /rooms-icon\.png/.test(img.what) && /404/.test(img.what), img ? `${img.step} (${result.steps.map((s: any) => s.stepNumber + "=" + s.url).join(" ")}): ${img.what}` : "missing");
    const problems = result.steps.flatMap((s: any) => s.problems ?? []);
    check("the broken picture and link are each listed once, not on every step", problems.length === 2, problems.map((p: any) => `${p.kind} ${p.target}`).join(" | "));
    const link = result.qa?.issues.find((i: any) => i.code === "FORM_BROKEN_LINK");
    check("a broken link in the quote form is reported, with its step", !!link && /Our prices/.test(link.what) && /doesn't exist \(404\)/.test(link.what), link?.what ?? "missing");
    const inView = (p: any) => !!p.picture && fs.existsSync(p.picture) && p.box && p.box.w > 0 && p.box.h > 0 && p.box.x >= 0 && p.box.y >= 0 && p.box.x + p.box.w <= 100.1 && p.box.y + p.box.h <= 100.1;
    check("each one has a picture with a red box around it", problems.length === 2 && problems.every(inView), JSON.stringify(problems.map((p: any) => p.box)));

    // The AI picks an answer that led out of the quote again: not pressed, asked again
    const dead = await run("0c AI repeats a dead-end answer", { qaApi: "ok", leak: false, mailLeak: false, deadEnd: true }, false);
    const ones = dead.result.steps.filter((s: any) => (s.actions ?? []).some((a: any) => /'One'/.test(a.selector))).length;
    check("a dead-end answer is pressed once, then the AI is made to pick another", deadEndCorrected && ones === 1, `pressed "One" ${ones} time(s), corrected ${deadEndCorrected}`);
    check("the walk then reaches the contact details", dead.result.diagnostics.outcome === "not_submitted", dead.result.failure ?? "");

    // The AI names a button that does not exist: asked again, and the walk goes on
    const guess = await run("0b AI makes up a button name", { qaApi: "ok", leak: false, mailLeak: false, wrongGuess: true }, false);
    check("a made-up button name is corrected and the walk reaches the contact details", guessCorrected && guess.result.diagnostics.outcome === "not_submitted", guess.result.failure ?? "");
    check("the correction is not counted as the website needing a retry", guess.result.diagnostics.retries.length === 0);
    const slowest = Math.max(0, ...guess.progress.map((l) => Number(/actions ([\d.]+)s/.exec(l)?.[1] ?? 0)));
    check("no 30 second wait for a card whose page has gone", slowest > 0 && slowest < 15, `slowest click ${slowest}s`);
    // The journey the dashboard shows (journey.ts)
    const { buildJourney } = await import("../src/journey");
    const story = buildJourney(guess.result);
    check("journey: each click by its own words, in order", story.cards.slice(0, 2).map((c) => c.did.map((d) => d.name).join("+")).join(" > ") === "Gas > One", story.cards.map((c) => c.did.map((d) => d.name).join("+")).join(" > "));
    check("journey: the wrong guess is told with the step it belongs to", story.cards[1]?.missedTries === 1);
    check("journey: where each click went", story.cards[0]?.moved === "new-page" && /\/rooms$/.test(story.cards[0]?.wentTo?.url ?? ""), story.cards[0]?.wentTo?.url);
    check("journey: ends before the details are sent", story.end === "stopped-before-send" && story.cards.at(-1)?.moved === "not-sent");
    check("journey: a picture and a marked place for every click", story.cards.every((c) => !!c.picture && fs.existsSync(c.picture) && c.did.some((d) => !!d.box)));
    check("nothing submitted", leads.length === 0, `${leads.length} lead(s)`);
    check("report says why: not on the allowed-sites list", /not on the allowed-sites list/.test(result.qa?.submit.reason ?? ""), result.qa?.submit.reason ?? "");
    process.env.WBT_ALLOWED_SUBMIT_HOSTS = "127.0.0.1";
  }

  // 1. guard refuses
  {
    const { result } = await run("1 guard refuses (QA API off)", { qaApi: "off", leak: false, mailLeak: false }, true);
    check("run stayed in safe mode", result.qa?.mode === "safe", result.qa?.mode);
    check("nothing submitted", leads.length === 0, `${leads.length} lead(s)`);
    check("report says submit NOT TESTED with the guard's reason", result.qa?.submit.status === "NOT TESTED" && /safety guard refused/.test(result.qa?.submit.reason ?? ""));
    check("verdict: stopped before submit (safe mode)", /Stopped before submit \(safe mode\)/.test(result.qa?.verdict ?? ""), result.qa?.verdict);
  }

  // 2. full QA submit
  let shown: any = null;
  {
    const { result } = await run("2 full QA submit on staging", { qaApi: "ok", leak: false, mailLeak: false }, true);
    shown = result;
    const qa = result.qa!;
    check("QA submit mode on staging", qa.mode === "qa-submit" && qa.environment === "staging", `${qa.mode}/${qa.environment}`);
    check("the lead reached the funnel's API with the real secret test email", leads.length === 1 && leads[0].includes(`qa+${SECRET}-${qa.runId}@${DOMAIN}`));
    check("the AI only ever saw the placeholder email", aiInputs.some((a) => a.includes("qa@webuildtrades.com")) && !aiInputs.some((a) => a.includes(DOMAIN)));
    check("postcode lookup answered from the saved address", qa.blocked.postcodeAnswers >= 1, `${qa.blocked.postcodeAnswers} answered`);
    check("tracking hits stopped, not sent", qa.blocked.tracking >= 2, `${qa.blocked.tracking} stopped`);
    check("Zapier call stopped", qa.blocked.crm >= 1);
    check("emails checked and all PASS", !!qa.messages?.checked && qa.messages.lines.every((l: any) => l.result === "PASS"), qa.messages?.lines.filter((l: any) => l.result === "FAIL").map((l: any) => l.check).join(", "));
    check("tracking table has generate_lead", qa.tracking.rows.some((r: any) => r.event === "generate_lead"));
    check("no leak stopped", qa.blocked.leaksPrevented === 0);
    check("payment NOT TESTED", qa.payment.status === "NOT TESTED");
    check("verdict: passed up to payment (not ALL GOOD)", /Passed up to payment: payment NOT TESTED/.test(qa.verdict), qa.verdict);
    check("no trace saved in a QA submit run", !result.diagnostics.trace);
  }

  // 3. planted leak
  {
    const { result } = await run("3 page leaks the contact details", { qaApi: "ok", leak: true, mailLeak: false }, true);
    check("the other host received nothing", otherHost.length === 0, `${otherHost.length} request(s)`);
    check("leak recorded", (result.qa?.blocked.leaksPrevented ?? 0) >= 1);
    check("CRITICAL issue in the report", !!result.qa?.issues.some((i: any) => i.severity === "Critical" && /outside the checked API/.test(i.name)));
    check("verdict shows issues", /issues? found/.test(result.qa?.verdict ?? ""), result.qa?.verdict);
  }

  // 4. email went somewhere other than the QA inbox
  {
    const { result } = await run("4 email sent outside the QA inbox", { qaApi: "ok", leak: false, mailLeak: true }, true);
    check("CRITICAL leak-check line", !!result.qa?.issues.some((i: any) => i.severity === "Critical" && i.code === "EMAIL_LEAK" && /Leak check/.test(i.what)));
  }

  // 5. Stripe live secret key in the browser, and the expected-events list
  {
    const events = await import("../src/qa/expectedEvents");
    check("expected event with a place", JSON.stringify(events.parseExpected("ga: generate_lead")) === JSON.stringify({ place: "Google Analytics", event: "generate_lead" }));
    check("expected event without a place", events.parseExpected("funnel_step").place === null);
    const saved = events.EXPECTED_EVENTS.default;
    events.EXPECTED_EVENTS.default = ["dataLayer: funnel_step", "ga: generate_lead", "meta: Lead", "ads: conversion"];
    const { result } = await run("5 Stripe live key in the page's script", { qaApi: "ok", leak: false, mailLeak: false, stripeLeak: true }, true);
    events.EXPECTED_EVENTS.default = saved;
    const issue = result.qa?.issues.find((i: any) => /Stripe live secret key/.test(i.name));
    check("CRITICAL: Stripe live secret key exposed", issue?.severity === "Critical", issue?.what);
    check("it says where: the script", /\/funnel\/app\.js/.test(issue?.what ?? ""));
    check("the key itself is not in the report", !JSON.stringify(result).includes(FAKE_STRIPE_KEY));
    const rows = result.qa?.tracking.rows ?? [];
    const missing = rows.filter((r: any) => r.fired === "not at all").map((r: any) => `${r.source}: ${r.event}`);
    check("expected events that fired aren't listed as missing", !missing.some((m: string) => /funnel_step|generate_lead|Lead$/.test(m)), missing.join(", "));
    check("expected Google Ads conversion listed as not fired", missing.includes("Google Ads: conversion"), missing.join(", "));
  }

  check("no saved file on disk contains the secret", filesContaining(data, SECRET).length === 0, filesContaining(data, SECRET).join(", "));

  // ---- the Test Report of scenario 2
  const qa = shown?.qa;
  if (qa) {
    say("\n==================== QA TEST REPORT (scenario 2) ====================");
    say(`Verdict:     ${qa.verdict}`);
    say(`Mode:        ${qa.mode} on ${qa.environment}   run ${qa.runId}`);
    say(`Submit:      ${qa.submit.status}`);
    say(`Payment:     ${qa.payment.status} (${qa.payment.reason})`);
    say("Steps:");
    for (const s of qa.steps) say(`  ${s.result}  step ${s.step}  ${new URL(s.url).pathname}${s.note ? `  (${s.note})` : ""}`);
    say("Emails (captured, not delivered):");
    for (const m of qa.messages?.messages ?? []) say(`  ${m.role.padEnd(8)} "${m.subject}"  ${m.status}  would have gone to ${m.wouldHaveGoneTo.join(", ")}${m.cc.length ? ` cc ${m.cc.join(", ")}` : ""}`);
    for (const l of qa.messages?.lines ?? []) say(`  ${l.result}  [${l.severity}] ${l.check}${l.detail ? ` - ${l.detail}` : ""}`);
    say("Tracking seen, not sent:");
    for (const r of qa.tracking.rows) say(`  ${r.event.padEnd(28)} ${r.source.padEnd(18)} step ${r.steps.join(",") || "-"}  fired ${r.fired}`);
    say(`Stopped:     ${qa.blocked.tracking} tracking, ${qa.blocked.crm} CRM, ${qa.blocked.finance} finance, ${qa.blocked.postcodeAnswers} postcode answered, ${qa.blocked.leaksPrevented} leaks`);
    say(`Issues:      ${qa.issues.length ? qa.issues.map((i: any) => `[${i.severity}] ${i.name}`).join("; ") : "none"}`);
    say("======================================================================");
  }

  say(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  say("test crashed:", err?.stack ?? err);
  process.exit(1);
});
