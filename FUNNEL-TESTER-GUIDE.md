# Funnel Tester: how it works and the workflow

As of 17 December 2026. For the full QA test mode details, see [README-QA-TEST-MODE.md](README-QA-TEST-MODE.md).

## Contents

1. [Summary](#1-summary)
2. [What the Funnel Tester checks](#2-what-the-funnel-tester-checks)
3. [Safety: safe mode and real test submissions](#3-safety-safe-mode-and-real-test-submissions)
4. [Workflow](#4-workflow)
5. [Reading the results](#5-reading-the-results)
6. [The "Ready for real test?" checklist](#6-the-ready-for-real-test-checklist)
7. [Running it locally](#7-running-it-locally)
8. [Error messages and what to do](#8-error-messages-and-what-to-do)
9. [What is still needed](#9-what-is-still-needed)
10. [Where the code lives](#10-where-the-code-lives)

---

## 1. Summary

The Funnel Tester now works end to end in safe mode. On 17 Dec 2026, all 5 funnels on funnels.webuildtrades.com reached the contact-details step on mobile and desktop, and nothing was sent. Real test submissions are built and tested, but stay off until the Laravel QA API on staging answers and three settings are fixed.

What this round of work added:

| Area | What changed |
| --- | --- |
| Issues | Every issue has a plain title, why it happened, numbered steps, who fixes it and a severity, from one shared list (the issue catalog). Repeated errors are counted once. |
| Known issues | "Mark as known" keeps an accepted issue visible but grey, with a note and an optional end date. It wakes up again when its details change. |
| Readiness | Each website page has a "Ready for real test?" checklist. "Run test submission" stays off while any line is red. |
| Allow test submits | A per-website switch, off by default, replaces editing the allowed-sites list by hand. |
| Summary page | One page lists every website with active issues, known issues and red checklist lines. |
| Finding funnels | Adding a website searches from its homepage. "Find more funnels" on the website page adds missed ones. |
| Live view | The website page shows each running test live: progress, current screenshot and step log. |
| Error messages | Every error names the tool and action, says what it means in plain words, and keeps the technical detail at the end. |
| Bugs fixed | A new funnel's first test was refused as "already running"; the EV funnel was named "Quote"; the safe-mode message gave the wrong reason. |

Checks passed: 199 automated test checks, both type-checks and a full production build.

---

## 2. What the Funnel Tester checks

The Funnel Tester fills in each client's quote form the way a visitor would, in a real Chrome browser, and reports anything broken. An AI reads each page and decides what to click and type; the tester does the clicking and records what happened.

It has two parts that run together:

- **The dashboard** (this app, the Funnel Test pages): where you add websites, start tests and read results.
- **The tester** (a separate program in `tester/`, on port 4000): opens Chrome, walks the funnel, takes screenshots and writes the report.

| Check | What it looks at | Fails a test? |
| --- | --- | --- |
| Quote form | Every step from the landing page to the contact details, on mobile and desktop | Yes |
| Landing page buttons | Every "Get a quote" button on the homepage opens the form | Yes |
| Results page buttons | Save quote, book, pay and similar buttons after the form | Yes |
| Prices | Prices shown match the pricing rules for that funnel | Yes, when rules exist |
| Emails (test submission only) | The owner, admin copy and customer emails were created and went only to the QA inbox | Yes |
| Tracking | Which Google Analytics, Google Ads and Meta events fired; none are really sent | Listed only |
| Page errors | Script errors and failed requests on the page | Listed only |
| Design | Small text, small buttons, overflow, broken images, on the funnel and on the whole website | Listed only |

---

## 3. Safety: safe mode and real test submissions

Every test runs in safe mode unless all safety checks pass, so a test can never create a real lead for a client by accident.

| | Safe mode (default) | Real test submission |
| --- | --- | --- |
| When | Always, unless every check below passes | Only when "Ready for real test?" is all green |
| How far it goes | Fills the form, including the contact details, then stops before Submit | Presses Submit, then checks the thank-you page, emails and tracking |
| Contact details used | Placeholder test details | A secret test email (qa+secret-run@domain) and a test phone number |
| Emails | None sent | Created by Laravel but delivered only to the QA inbox, never the client |
| Leads in the CRM | None | Marked as test and kept out of the client's CRM |
| What the result says | "Not tested (stopped before Submit)" plus the reason | Passed or failed, with every issue |

What the tester always blocks, in both modes:

- Google Analytics, Google Ads and Meta hits are recorded, not sent.
- Zapier and other CRM calls get a fake "success" and go nowhere.
- Payment and finance requests (Stripe, Kanda, Humm) are stopped.
- Contact details sent anywhere except the checked QA API are stopped and reported as Critical.
- A Stripe live secret key seen in the browser is reported as Critical; the key itself is never stored.

What is never shown anywhere (logs, reports, screenshots, AI prompts): the QA secret, API tokens, SMS codes and full phone numbers. Phone numbers show as "Number 1 (…9700)", and screenshots cover the phone field.

---

## 4. Workflow

A test runs from adding a website to a report you act on. The safety gate in the middle decides whether Submit is pressed.

```mermaid
flowchart LR
    A["1. Add website<br/>Funnels found from the homepage"] --> B["2. Run test<br/>Funnels queued, one at a time"]
    B --> C["3. Quote buttons<br/>Every Get a quote button is clicked"]
    C --> D["4. Walk the form<br/>AI fills each step, mobile then desktop"]
    D --> G{"All checks green?"}
    G -- no --> S["5a. Stop before Submit<br/>Safe mode: nothing sent, reason shown"]
    G -- yes --> T["5b. Submit as a test<br/>Test email and phone, emails to QA inbox,<br/>results page checked"]
    S --> R["6. Report<br/>Issues: why, steps, who"]
    T --> R
    R --> F["7. Fix or mark known"]
    F -- run again --> B
```

Steps 1 to 6 run by themselves once you press Run test; step 7 is yours. Today every run takes the "no" branch until the checklist is green.

Step by step:

1. **Add the website** on the Funnel Test list. The tester searches from its homepage for quote funnels (boiler, solar, EV and so on). Missed one later? Press **Find more funnels** on the website page.
2. **Press Run test** on the list. The website's funnels go into a queue and run one at a time. Keep that tab open until the queue ends.
3. **Quote buttons**: the homepage's "Get a quote" buttons are each clicked to check they open the form.
4. **Walk the form**: the AI answers each step like a visitor, on mobile and then on desktop with the same answers. Watch it live on the website page, or in the Chrome window.
5. **The safety gate** checks the "Ready for real test?" list. If anything is red, the run fills the contact details and stops (5a). If all is green, it submits with the secret test identity and checks the thank-you page, emails and tracking (5b).
6. **Report**: the result is saved on the funnel, with every issue explained.
7. **Act on it**: fix what the steps say, or **Mark as known**. Then run again.

---

### How fast tests run

| | Safe mode | Real test submits |
|---|---|---|
| Mobile and desktop | At the same time | Mobile first, then desktop |
| Pause between two tests on one website | 15 seconds | 90 seconds |

A website that blocks the tester or stops answering gets the slower pace for 7 days. To change the pace, set `FUNNEL_PARALLEL_DEVICES` or `FUNNEL_SITE_PAUSE_SEC` in `tester/.env.local`.

### See exactly what the tester did

On a website page, press **Step by step** next to a device. It shows the test as a story:

1. **The overview:** every question and the answer given, from the first page to the last. Click a line to jump to it.
2. **Each step:** the page, a picture with a red box around what was clicked, and where that click went.
3. **The end:** finished, stopped on purpose before Submit, or stuck, and which parts were not tested.

Errors, requests and tracking are under **Technical details** at the bottom. Tests from before this was added open too, but without the red boxes: run the test again to get them.

## 5. Reading the results

A funnel is "not working" only when its test failed or a results-page button failed. Everything else is listed but doesn't change the status.

| Status | Meaning | What to do |
| --- | --- | --- |
| Working | The form went through on every device tested | Nothing |
| Not tested (stopped before Submit) | The form worked up to the contact details; Submit wasn't pressed | Nothing, or fix the checklist to test the rest |
| Not working | The test failed, or a results-page button failed | Open the issue and follow its steps |
| Known issue · quiet | Every problem on it was marked as known | Nothing until it wakes up again |
| Testing… | A test is running now | Watch the live view on the website page |
| Not tested yet | No test has run | Press Run test |

Each issue opens to show:

1. **What the tester saw**: the exact error or page text.
2. **Why this happened**, in plain words.
3. **What to do**, as numbered steps.
4. **Who does it**: You, Poornima (Laravel), the client's website, or a tester bug (us).
5. **Severity**: Critical (shown with ❌), Warning (⚠️) or Info. The same error seen several times is listed once, with "seen N times".

**Mark as known.** For a problem you accept for now (for example, a client's script error you can't fix), press **Mark as known**, add a note and, if you like, a "Quiet until" date. It stays visible but grey and doesn't change the status. It becomes active again by itself when its details change or the date passes. Use the **Active / Known / All** tabs to filter.

**Where to look:**

- **Funnel Test list** (`/funnel-test`): one line per website with its status.
- **Website page** (See Details, `/funnel-test/site/<website>`): every funnel, its issues, the live view while testing, the QA test mode panel, and the design and pricing checks.
- **All websites summary** (`/funnel-test/summary`): every website with active issues, known issues and red checklist lines, busiest first.
- **Issues overview** (`/funnel-test/issues`): every saved test run grouped by what went wrong.

---

### The Full QA report

The website page has a **Full QA report** with pages checked and not checked (and why), every quote form test, API prices against page prices, bugs, and what to fix first. Press **Run full QA check** to refresh all of it, or **Save as HTML** to share it. Details are in section 17 of README-QA-TEST-MODE.md.

## 6. The "Ready for real test?" checklist

A real test submission starts only when every line is green. Click a red line on the website page to see why it is red, the steps to fix it and who does it.

| Line | Green when | Who | Status on 17 Dec |
| --- | --- | --- | --- |
| Test submits allowed on this website | The website's "Allow test submits" switch is on (or it is in WBT_ALLOWED_SUBMIT_HOSTS) | You | Green for funnels.webuildtrades.com |
| Live submits switched on | WBT_ALLOW_LIVE_SUBMIT=true | You | Green |
| QA test secret set | WBT_QA_SECRET has 16 or more letters and numbers, the same value on Laravel | You and Poornima | Red: too short |
| QA API address and token set | WBT_QA_API_URL and WBT_QA_API_TOKEN are set | You and Poornima | Green |
| QA test email domain set | WBT_QA_EMAIL_DOMAIN is a bare domain, such as webuildtrades.com | You and Poornima | Red: set to a full email address |
| QA API reachable (staging) | Laravel's /api/qa/status answers | Poornima | Red: staging.webuildtrades.com fails the secure connection |
| Laravel QA mode set up | QA inbox, QA mail server, sender, test phones and the qa_messages table are set | Poornima | Unknown until the API answers |
| Stripe test mode confirmed | Staging uses a Stripe test key | Poornima | Unknown until the API answers |
| Test phone numbers available | At least one SMS test number is free | You | Green: 2 numbers |
| Tracking: expected events filled in | `tester/src/qa/expectedEvents.ts` lists the events for this funnel type | You | Red for roofing |
| Live server only: blockers done, site approved | The go-live blockers are cleared and the site was approved for a watched test | You and Poornima | Not needed on staging |

The **Allow test submits** switch asks you to confirm first. Switch it on only after Poornima confirms the website's form goes to the Laravel quote builder with QA test mode installed; any other form would create a real lead.

---

## 7. Running it locally

One command starts both parts. In the project folder run `npm run dev:all`, then open http://localhost:3000/funnel-test.

| Part | Address | Notes |
| --- | --- | --- |
| Dashboard | http://localhost:3000 | Sign in with an admin account (listed in ADMIN_EMAIL) |
| Tester | http://localhost:4000 | Runs the tests; not opened in a browser |

The tester's settings live in `tester/.env.local` (a template is in `tester/.env.local.example`). Restart the tester after changing it. Never paste the secret or tokens into chat, tickets or screenshots.

| Setting | What it does |
| --- | --- |
| WBT_HEADLESS | false = Chrome windows open on screen while testing; true = hidden |
| WBT_ALLOW_LIVE_SUBMIT | true = real submits are allowed when every other check passes |
| WBT_ALLOWED_SUBMIT_HOSTS | Optional extra list of websites allowed to submit; the per-website switch is the usual way |
| WBT_QA_SECRET | Secret part of the test email, 16+ letters and numbers, same value on Laravel |
| WBT_QA_EMAIL_DOMAIN | Domain of the test email, for example webuildtrades.com |
| WBT_QA_API_URL and WBT_QA_API_TOKEN | Address and token of the Laravel QA API on staging |
| WBT_QA_INBOX | The QA inbox that receives the captured test emails |
| TWILIO_PHONE_NUMBERS | The SMS test numbers |

Keep the Funnel Test list tab open while a "Run test" queue is going: that tab starts each next funnel. Watch progress on the website page in another tab.

To check the code after a change:

| Where | Command | What it checks |
| --- | --- | --- |
| `tester/` | `npm test` | All 199 tester checks: issue catalog, phone masking, whole-site check, pricing, and a full dummy QA run |
| `tester/` | `npm run test:qa` | Only the full dummy test submission (sends nothing out) |
| `tester/` | `npx tsc --noEmit -p .` | Tester type-check |
| project root | `npx tsc --noEmit -p .` | Dashboard type-check |
| project root | `npx next build` | Full production build of every page and route |

---

## 8. Error messages and what to do

Every error now reads "Tool · Action: what it means. Details: the original error", so the first words say where it came from. For example:

> Funnel Test · Run test: The database didn't accept the request… Details: column funnels.test_status does not exist (database error 42703)

| Message starts with | Usually means | What to do |
| --- | --- | --- |
| Stopped by safe mode … the safety guard kept this run safe: … | A checklist line is red; the reasons follow | Fix the named lines, then run again |
| A test is already running for this funnel | That funnel is mid-test | Wait, or press Stop |
| This funnel was tested less than … ago | Cool-down that protects the SMS test numbers | Wait, or choose to test again anyway |
| QA test mode · Check set-up: Couldn't reach the QA API | The Laravel staging API doesn't answer | Poornima checks the address and that QA mode is installed |
| The database table … doesn't exist yet | A migration hasn't been run | Run that file from the `migrations` folder in the Supabase SQL Editor |
| The database (Supabase) isn't answering | Supabase is down or slow | Wait a minute and try again |
| No test phone number can receive SMS codes | Both numbers are blocked or at today's limit | Wait for the time shown |
| Couldn't connect … the network request failed | Internet or the tester is off | Check the connection; restart with `npm run dev:all` |
| Your session has expired / Unauthorized | Signed out | Sign in again |

Errors found on a client's page (not in our tool) appear as issues, not as red banners. Script errors with no message now name the script and line, for example "a script reported an error without a message (from /boiler-funnel/boiler/page-script-10.js line 49)".

---

## 9. What is still needed

Real test submissions are blocked by three settings and the staging QA API. Everything else is ready.

- [ ] Set WBT_QA_SECRET to 16 or more letters and numbers in `tester/.env.local`, and share it privately with Poornima (You)
- [ ] Set WBT_QA_EMAIL_DOMAIN to a bare domain such as webuildtrades.com, agreed with Poornima (You)
- [ ] Install the QA test mode package on the staging Laravel API, run its migration and tests (needs PHP), and send the working API address (Poornima)
- [ ] Confirm Stripe test mode on staging (Poornima)
- [ ] Fill in the expected tracking events per funnel type, starting with roofing (You)
- [ ] Run `migrations/add_funnel_known_issues.sql` once in the Supabase SQL Editor so "Mark as known" can save (You)
- [ ] Review and commit this round of work; nothing is committed yet (You)

Problems found on funnels.webuildtrades.com for its developer (none of them stop the forms):

1. A filter-tab script fails on 27 of 30 pages (appendChild of null).
2. The menu script fails on every click on funnel pages (contains of null).
3. Scripts load in the wrong order on 2 pages (jQuery is not defined, closeButton is not defined).
4. The EV funnel shows one extra script error on mobile (Unexpected token ':').
5. No Google Tag Manager, Google Analytics or Meta tracking on these pages.
6. Small tap targets (slider dots 10×10 px), small footer text (12–13 px) and a quote button that blends into the background.

---

## 10. Where the code lives

| What | File |
| --- | --- |
| Every issue's title, why, steps, who and severity | `tester/src/issueCatalog.ts` |
| The browser walk (AI fills the form) | `tester/src/aiWalker.ts` |
| Safety guard (decides safe mode or real submit) | `tester/src/qa/guard.ts`, `tester/src/qa/config.ts` |
| QA Test Report (issues, emails, tracking, verdict) | `tester/src/qa/report.ts` |
| Expected tracking events per funnel type | `tester/src/qa/expectedEvents.ts` |
| Whole-website design check | `tester/src/siteCheck.ts` |
| Price checks and rules | `tester/src/pricing.ts`, `tester/pricing-rules/` |
| Tester server (all its endpoints) | `tester/src/server.ts` |
| Funnel Test list page | `app/funnel-test/page.tsx` |
| Website page | `app/funnel-test/site/[host]/page.tsx` |
| All websites summary | `app/funnel-test/summary/page.tsx` |
| QA panel, checklist, issue list, live view | `components/funnel-test/` |
| Issues per device, readiness, known issues | `utils/site-issues.ts`, `utils/readiness.ts`, `utils/known-issues.ts` |
| Plain-English error messages | `utils/api-error.ts` |
| Known-issue table | `migrations/add_funnel_known_issues.sql` |
| Laravel QA test mode package (copy) | `qa-test-mode/laravel/` |
