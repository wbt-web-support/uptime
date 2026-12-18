/** The journey (journey.ts, journeyCapture.ts): what was on the page, what was pressed, where it went. */
import { chromium } from "playwright";
import { buildJourney, describeValue, movedBetween, pageLabel, plainUrl, wasSkipped, type JourneyPage, type JourneyStep } from "../src/journey";
import { readJourneyActions, readJourneyPage } from "../src/journeyCapture";

let failures = 0;
const say = (s: string) => console.log(s);
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`);
}

const p = (url: string, question: string, sig = 1): JourneyPage => ({ url, question, sig });
const step = (n: number, journey?: JourneyStep, extra: object = {}) => ({ stepNumber: n, url: "https://a.test/quote/?x=1", actions: [], screenshot: `${n}.png`, ...(journey ? { journey } : {}), ...extra });

async function main() {
  say("## pages and addresses");
  check("the ?query is never kept", plainUrl("https://a.test/quote/?email=x@y.test#top") === "https://a.test/quote");
  check("a #/route is a page of its own", plainUrl("https://a.test/#/rooms?x=1") === "https://a.test#/rooms");
  check("short page name", pageLabel("https://a.test/quote/") === "/quote" && pageLabel("https://a.test/") === "a.test");
  check("a new address is a new page", movedBetween(p("https://a.test/a", "Q1"), p("https://a.test/b", "Q1")) === "new-page");
  check("another question on the same address", movedBetween(p("https://a.test/a", "Q1"), p("https://a.test/a/", "Q2", 2)) === "next-question");
  check("same question, something new on it", movedBetween(p("https://a.test/a", "Q1"), p("https://a.test/a", "Q1", 2)) === "updated");
  check("nothing happened", movedBetween(p("https://a.test/a", "Q1"), p("https://a.test/a", "Q1")) === "same");

  say("## personal details are only described");
  check("email", describeValue("qa+secret@x.test") === "a test email address");
  check("phone", describeValue("+447700900001") === "a test phone number" && describeValue("Number 1 (…0001)") === "a test phone number");
  check("SMS code", describeValue("****") === "the SMS code (hidden)" && describeValue("482913", "#otp") === "the SMS code (hidden)");
  check("a postcode stays readable", describeValue("AA90 1XX", "#postcode") === "AA90 1XX");

  say("## the story");
  const pressed = (name: string) => [{ kind: "pressed" as const, name }];
  const Q = (q: string, sig: number) => p("https://a.test/quote", q, sig);
  const story = buildJourney({
    completed: false,
    failure: "Stopped by safe mode at step 4: ...",
    steps: [
      step(1, { from: Q("Where?", 1), did: pressed("Home"), picture: "1_before.png", to: Q("Where?", 1) }),
      step(2, { from: Q("Which roof?", 2), did: [], picture: null, to: Q("Which roof?", 2) }),
      step(3, { from: Q("Which roof?", 2), did: pressed("Land"), picture: "3_before.png", to: Q("Your details", 3) }),
      step(4, { from: Q("Your details", 3), did: [{ kind: "filled", name: "First name", value: "wbt" }], picture: "4_before.png", to: Q("Your details", 3), notSent: true }),
    ],
  });
  check("a step where nothing was pressed is not counted", story.cards.map((c) => c.number).join() === "1,2,3" && story.cards[1].missedTries === 1);
  check("where it went comes from the settled next page", story.cards[0].moved === "next-question" && story.cards[0].wentTo?.question === "Which roof?");
  check("the contact details are shown as not sent", story.end === "stopped-before-send" && story.cards[2].moved === "not-sent" && story.cards[2].afterPicture === "4.png");
  check("a failed test is not called finished", buildJourney({ completed: false, failure: "Stuck at step 1", steps: [step(1)] }).end === "failed");
  const done = buildJourney({ completed: true, failure: null, steps: [step(1, { from: Q("Where?", 1), did: pressed("Home"), picture: null, to: Q("Thanks", 2) }), step(2, { from: Q("Thanks", 2), did: [], picture: null, to: Q("Thanks", 2) })] });
  check("the thank-you page is the end, not a step", done.cards.length === 1 && done.lastPicture === "2.png");
  const old = buildJourney({ completed: true, failure: null, steps: [step(1, undefined, { actions: [{ type: "click", selector: ".card:has-text('Home')" }, { type: "fill", selector: "#phone", value: "Number 1 (…0001)" }] })] });
  check("an older report still opens", old.old && old.cards[0].pictureIsAfter && old.cards[0].did[0].name === "Home" && old.cards[0].did[1].value === "a test phone number");
  check("an empty report doesn't crash", buildJourney({ completed: false, failure: null }).cards.length === 0);

  say("## reading a real page");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 600 } });
    await page.setContent(`<header><h1 style="font-size:60px">BOOK ONLINE</h1></header>
      <div style="display:none"><h2>Old question?</h2><div class="card">Workplace</div></div>
      <h2>Roof or land?</h2><div class="card" style="position:absolute;left:100px;top:300px;width:200px;height:60px">Land</div>
      <label for="r" style="position:absolute;left:500px;top:300px;width:100px;height:30px">Both</label><input id="r" type="radio" style="position:absolute;opacity:0;width:1px;height:1px">
      <input id="mail" type="email" placeholder="Email address" value="typed@before.test"><div style="height:3000px"></div>`);
    const at = await readJourneyPage(page);
    check("the visible question, not the site's header or a hidden step", at.question === "Roof or land?", at.question);
    const { did } = await readJourneyActions(page, [
      { type: "click", selector: ".card" },
      { type: "check", selector: "#r" },
      { type: "fill", selector: "#mail", value: "qa@x.test" },
      { type: "click", selector: ".made-up" },
    ]);
    check("the visible card is named, not a hidden one", did[0]?.name === "Land", did[0]?.name);
    check("its place on the picture", JSON.stringify(did[0]?.box) === JSON.stringify({ x: 10, y: 50, w: 20, h: 10 }), JSON.stringify(did[0]?.box));
    check("a hidden radio button is marked by its label", did[1]?.name === "Both" && did[1]?.box?.x === 50, JSON.stringify(did[1]));
    check("a field has its own name, never what was typed", did[2]?.name === "Email address" && did[2]?.value === "a test email address" && !JSON.stringify(did).includes("@"));
    // Listed by its selector words; the step drops it with the walker's "not found" note
    check("something that isn't on the page is still listed for the walker to judge", did.length === 4, JSON.stringify(did.map((d) => d.name)));
    check("looking changed nothing", (await page.locator("#r").isChecked()) === false && (await page.inputValue("#mail")) === "typed@before.test");
    await page.setContent(`<h1 style="font-size:30px">Solar made easy</h1><div style="height:2500px"></div><h2 style="font-size:50px">How do solar panels work?</h2><a class="go">Get a quote</a>`);
    await page.evaluate("scrollTo(0, 9999)");
    const landing = await readJourneyPage(page);
    // The page says "don’t" (curly), the AI wrote "don't": still listed, by the selector's words
    await page.setContent(`<div class="card">No, I don’t want battery storage</div>`);
    const curly = await readJourneyActions(page, [{ type: "click", selector: `.card:has-text("No, I don't want battery storage")` }]);
    check("a button the page spells differently is still listed", curly.did.length === 1 && curly.did[0].name === "No, I don't want battery storage", JSON.stringify(curly.did));
    const otp = await readJourneyActions(page, [{ type: "fill", selector: "#missing-otp", value: "123456" }], true);
    check("an SMS code is hidden even when named from the selector", otp.did[0]?.value === "the SMS code (hidden)", JSON.stringify(otp.did));
    check("a landing page is named by its first screen", landing.question === "Solar made easy", landing.question);
  } finally {
    await browser.close();
  }
  // Notes from applyActions: every way of leaving a selector alone
  const notes = [
    `didn't press "a.skip:visible" - it's the page's "Skip to content" link, not part of the quote.`,
    `skipped "#r2" - "Type" is a single-choice question and was already answered`,
    `skipped click on "#go" - "Name" couldn't be filled in`,
    `skipped fill on "#pc" - field is readonly (already pre-filled)`,
    `uploaded the test photo via "#photo"`,
  ];
  check("skip link not pressed", wasSkipped(notes, "a.skip"));
  check("answered radio not pressed", wasSkipped(notes, "#r2"));
  check("held-back click", wasSkipped(notes, "#go"));
  check("read-only field", wasSkipped(notes, "#pc"));
  check("a done action is not skipped", !wasSkipped(notes, "#photo"));
  check("a longer selector isn't mistaken for a shorter one", !wasSkipped(notes, "#r"));
  check("a selector that wasn't on the page", wasSkipped([`selector not found in frame 0: ".made-up"`], ".made-up"));
  check("an action that failed", wasSkipped([`action failed (click .card:has-text("Yes") in frame 0): Timeout`], `.card:has-text("Yes")`));
  check("another selector's failure isn't this one's", !wasSkipped([`selector not found in frame 0: ".made-up"`, `action failed (click #a in frame 0): x`], "#b"));
  say(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error("crashed", e);
  process.exit(1);
});
