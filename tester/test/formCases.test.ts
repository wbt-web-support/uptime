/**
 * Quote form test cases (src/formCases.ts): the rows built from a walk's result.
 *
 *   npx tsx test/formCases.test.ts
 *
 * Then the validation and Back checks on small made-up forms in a headless browser.
 * Nothing leaves this PC.
 */
import { chromium } from "playwright";
import { buildFormCases, looksLikeFormSend, probeBack, probeValidation, submitPosts, type WalkForCases } from "../src/formCases";

const say = (...args: unknown[]) => process.stdout.write(args.join(" ") + "\n");
let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`);
}

const steps = (n: number) => Array.from({ length: n }, (_, i) => ({ stepNumber: i + 1, actionWarnings: [] as string[] }));
const base: WalkForCases = {
  completed: false,
  failure: "Stopped before submit (safe mode) at step 9",
  outcome: "not_submitted",
  steps: steps(9),
  finalActions: [],
  apiCalls: [],
  live: false,
  whyNotLive: "Live submit is on, but the safety guard kept this run safe: secret too short.",
  emails: null,
  probes: [{ test: "Validation: empty required fields", steps: "x", expected: "x", actual: "It stayed on the step.", result: "PASS" }],
};
const byName = (cases: ReturnType<typeof buildFormCases>, t: string) => cases.find((c) => c.test === t);

say("## safe mode");
const safe = buildFormCases(base);
check("all steps worked counts as PASS in safe mode", byName(safe, "Every step opens and Next works")?.result === "PASS");
check("the active checks are included", !!byName(safe, "Validation: empty required fields"));
check("submit is NOT CHECKED with the guard's reason", byName(safe, "Submit sends the quote")?.result === "NOT CHECKED" && /secret too short/.test(byName(safe, "Submit sends the quote")!.actual));
check("emails, double submit, results buttons and dashboard are NOT CHECKED", ["Emails sent", "No double submit", "Results page buttons", "Saved in the admin dashboard"].every((t) => byName(safe, t)?.result === "NOT CHECKED"));
check("every NOT CHECKED row says why", safe.filter((c) => c.result === "NOT CHECKED").every((c) => c.actual.length > 10));

say("## a failed walk");
const failed = buildFormCases({ ...base, outcome: "failed", failure: "Action execution failed at step 4: selector not found", steps: steps(4) });
check("a walk that got stuck FAILS, with the step", byName(failed, "Every step opens and Next works")?.result === "FAIL" && /step 4/.test(byName(failed, "Every step opens and Next works")!.actual));

check("Submit is NOT CHECKED when the form never got that far", byName(failed, "Submit sends the quote")?.result === "NOT CHECKED");
const guess = buildFormCases({ ...base, steps: [...steps(3), { stepNumber: 4, actionWarnings: ['selector not found in frame 0: ".made-up"', "the AI named a button that isn't on the page"] }] });
check("a button name the AI made up is not blamed on the website", !byName(guess, "Buttons answered first time"));

say("## a live submit");
const live = buildFormCases({
  ...base,
  completed: true,
  failure: null,
  outcome: "passed",
  live: true,
  whyNotLive: null,
  finalActions: [{ label: "Book a survey", error: null }, { label: "Save quote", error: "nothing happened" }],
  apiCalls: ["200 POST https://api.test/api/save-quotes -> {}", "200 POST https://api.test/api/save-quotes -> {}", "200 GET https://api.test/api/get-products -> []"],
  emails: { checked: true, count: 2 },
});
check("submit PASSES", byName(live, "Submit sends the quote")?.result === "PASS");
check("the form sent twice FAILS, with the address", byName(live, "No double submit")?.result === "FAIL" && /save-quotes ×2/.test(byName(live, "No double submit")!.actual), byName(live, "No double submit")?.actual);
check("a broken results button FAILS, by name", byName(live, "Results page buttons")?.result === "FAIL" && /Save quote/.test(byName(live, "Results page buttons")!.actual));
check("emails arrived PASS", byName(live, "Emails sent")?.result === "PASS");

say("## submitPosts");
const posts = submitPosts(["200 POST https://x.test/api/save-quotes?a=1 -> {}", "500 POST https://x.test/api/save-quotes -> {}", "200 POST https://x.test/api/track -> {}", "[payment-key] Found"]);
check("counts only successful form-like POSTs, without the query", posts.get("https://x.test/api/save-quotes") === 1 && posts.size === 1, JSON.stringify([...posts]));

say("## which blocked requests count as the form being sent");
const send = (u: string) => looksLikeFormSend(new URL(u), "funnels.site.test");
check("the form's own server and its API count", send("https://funnels.site.test/x") && send("https://api.other.test/api/save-quotes"));
check("analytics, error loggers and tracking paths do not count", !send("https://www.google-analytics.com/g/collect") && !send("https://o1.ingest.sentry.io/api/1/envelope/") && !send("https://api.other.test/track") && !send("https://cdn.other.test/x"));

async function browserChecks() {
  say("## validation and Back on made-up forms");
  const browser = await chromium.launch({ headless: true, channel: "chrome" });
  const page = await browser.newPage();
  page.on("dialog", (d) => void d.accept().catch(() => {}));
  const actions = [{ type: "fill", selector: "#email", value: "a@b.test" }, { type: "click", selector: "#go" }];
  const block = { blockAll: false, attempts: 0 };
  const form = (onclick: string) => `<input id="email" type="text"><button id="go" type="button" onclick="${onclick}">Submit</button>`;

  await page.setContent(form("alert('Please enter a valid email address.')"));
  let r = await probeValidation(page, actions, block);
  check("a pop-up message counts as an error message", r.length === 2 && r.every((c) => c.result === "PASS" && /valid email address/.test(c.actual)), r[0].actual);
  await page.setContent(form(""));
  r = await probeValidation(page, actions, block);
  check("no message at all FAILS", r.every((c) => c.result === "FAIL" && /no message/.test(c.actual)));
  await page.setContent(form("document.body.innerHTML='Thanks'"));
  r = await probeValidation(page, actions, block);
  check("moving on with empty fields FAILS", r[0].result === "FAIL" && /moved on/.test(r[0].actual));

  // Two steps; Back is a plain <div>, as on the real funnels
  const twoSteps = (first: string, onBack = "") =>
    `<div id="one" style="display:none">${first}</div><div id="two"><input id="email"></div><div onclick="${onBack};document.getElementById('one').style.display='block';document.getElementById('two').style.display='none'"><i></i> Back</div>`;
  const fill = { selector: "#postcode", value: "AA90 1XX" };
  await page.setContent(twoSteps('<input id="postcode" value="aa901xx">'));
  let b = await probeBack(page, { fill }, block);
  check("Back that isn't a real button is found, and a kept postcode PASSES", b.result === "PASS", b.actual);
  await page.setContent(twoSteps('<input id="postcode" value="AA90 1XX">', "document.getElementById('postcode').value=''"));
  b = await probeBack(page, { fill }, block);
  check("an emptied postcode FAILS", b.result === "FAIL" && b.code === "FORM_BACK_LOSES_DATA", b.actual);
  await page.setContent(twoSteps('<label><input type="radio" name="q" checked> Yes</label><label><input type="radio" name="q"> No</label>'));
  check("a kept option PASSES", (await probeBack(page, { answer: "Yes" }, block)).result === "PASS");
  await page.setContent(twoSteps('<label><input type="radio" name="q"> Yes</label>'));
  check("an unticked option FAILS", (await probeBack(page, { answer: "Yes" }, block)).result === "FAIL");
  await page.setContent(twoSteps('<div class="card">Gas</div><div class="card">Oil</div>'));
  b = await probeBack(page, { answer: "Gas" }, block);
  check("plain cards that show no selection are NOT CHECKED, not failed", b.result === "NOT CHECKED" && /doesn't show/.test(b.actual), b.actual);
  await page.setContent('<input id="email">');
  check("no Back button is NOT CHECKED", /no Back button/.test((await probeBack(page, { answer: "Gas" }, block)).actual));
  await page.setContent(twoSteps('<input id="postcode" value="AA90 1XX">') + '<div style="position:fixed;inset:0;z-index:9"></div>');
  check("a Back button under something else is still pressed", (await probeBack(page, { fill }, block)).result === "PASS");
  check("requests are allowed again after each check", block.blockAll === false);
  await browser.close();
}

browserChecks()
  .catch((err) => check("the browser checks ran", false, String(err)))
  .finally(() => {
    say(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
    process.exit(failures === 0 ? 0 : 1);
  });
