# QA test mode: how to use it

For how the whole Funnel Tester works, its workflow and the current status, see [FUNNEL-TESTER-GUIDE.md](FUNNEL-TESTER-GUIDE.md).

QA test mode lets the Funnel Tester send a real quote request through a funnel without creating a lead for the client, and without any email reaching the client or a real customer.

It has two parts:

| Part | Where | Who runs it |
|---|---|---|
| Laravel QA test mode | `app/QaTestMode/` on branch `qa-test-mode` in the API repo (local only, not pushed) | Poornima reviews it, tests it on staging and deploys it |
| Copy of the Laravel part | `qa-test-mode/laravel/` in this repo | For handing over: the same files, ready to copy into the API repo |
| Tester side | `tester/src/qa/` plus the QA panel on each website page | You, in this app |

The Laravel part has its own README for Poornima at `app/QaTestMode/README.md` on that branch.

**Copy for hand-over:** `qa-test-mode/laravel/` holds the same Laravel files: the package, its migrations, its tests, the `config/app.php` change (as `config/app.php.patch`) and the package README. Its own `README.md` explains how to copy it into the API repo, which env vars it needs, and how to run its tests on staging. The `qa-test-mode` branch in the API repo is left as it is.

---

## 1. What counts as a test

A submit is a **test** only when it carries **both**:

- the secret test email `qa+<SECRET>-<RUNID>@<QA domain>`, and
- one of the test phone numbers.

Everything else is a **real customer** and works exactly as it does today. Live traffic is never treated as a test by default.

For a test submit, Laravel does the following:

- Builds the emails as normal, then sends them **only to the QA inbox**, through the separate QA mail server. It never uses the client's own mail server. To, Cc, Bcc and Reply-To are removed. A copy is saved in `qa_messages`.
- Marks the saved lead `is_test = 1`. Test leads are never delivered to clients, never replayed, and are deleted after 30 days.
- Answers the paid postcode lookup from saved addresses: use **AA90 1XX** (the test postcode), **SW1A 1AA** or **EC1A 1BB**.
- Refuses to create a Stripe payment unless Stripe is on a **test** key.

If anything goes wrong on a test email, that email is **blocked**. It never falls back to the client. If something goes wrong in the QA code while a **real** lead is coming in, the real email still goes out as it does today.

`QA_TEST_ENABLED=false` in Laravel switches all of this off and brings back exactly today's behaviour.

---

## 2. Set-up in this app (`tester/.env.local`)

The empty lines are already in `tester/.env.local`. A backup of the file from before this change is at `tester/.env.local.bak-2026-12-16`. `tester/.env.local.example` lists every setting with an explanation. Fill them in with the values Poornima sets on staging:

```
WBT_ALLOW_LIVE_SUBMIT=true          # the existing master switch; without it every run is safe mode
WBT_ALLOWED_SUBMIT_HOSTS=           # allowed-sites list (see below); empty = funnels.webuildtrades.com only
WBT_QA_SECRET=                      # same as QA_TEST_SECRET in Laravel (16+ letters and numbers)
WBT_QA_EMAIL_DOMAIN=                # same as QA_TEST_EMAIL_DOMAIN
WBT_QA_API_URL=                     # Laravel base URL, the part before /api (staging first)
WBT_QA_API_TOKEN=                   # same as QA_API_TOKEN (24+ characters)
WBT_QA_INBOX=                       # the QA inbox address
WBT_QA_LIVE_BLOCKERS_CLEARED=false  # "true" only after the 3 go-live blockers (section 6)
```

### Allowed-sites list

Real submits (`WBT_ALLOW_LIVE_SUBMIT` and QA test submits) only happen on allowed websites. Every website in the tool is still tested in safe mode; the list only decides where the final submit may really be pressed.

A website is allowed when either:

- its **Allow test submits** switch is on. The switch is on the website page, in the QA test mode panel. It is off for every website until you switch it on, and it asks you to confirm first. It is saved by the tester in `qa-submit-sites.json`;
- or it is in `WBT_ALLOWED_SUBMIT_HOSTS` in `tester/.env.local`. This is a comma-separated list of host names; subdomains of a listed host are allowed too. When it is not set, only **funnels.webuildtrades.com** is in it.

Only switch a website on when Poornima has confirmed that its form goes to the Laravel quote builder with QA test mode installed. A website whose form goes anywhere else would get a real lead. The tester also stops any request that tries to send the test contact details somewhere other than the checked QA API.

Switching a website on is not enough by itself. Every other line of **Ready for real test?** must be green too.

Every website that isn't allowed stays in safe mode. The report says *"… is not on the allowed-sites list for real submits"*, and the QA panel shows the same reason.

Do not share or paste the secret or the token anywhere. The tester never prints them. Logs, progress messages, saved reports and screenshots show `•••` instead of the secret.

Restart the tester after changing `.env.local` (`npm run dev:all`).

---

## 3. Running a test submission

1. Open **Funnel Test** and click a website.
2. Look at the **QA test mode** panel:
   - **TEST submits on (staging)** means you are ready.
   - **SAFE: no submits** means something is missing.
   - The **Ready for real test?** checklist shows one line per requirement, green or red. Click a red line to see why it is red, what to do (numbered steps) and who does it. Press **Check set-up** after fixing something.
3. Press **Run test submission** next to a funnel. This runs the normal test on mobile and desktop. The button stays off while any checklist line is red; hovering it says which ones. Normal tests (safe mode) still run with **Run test**.

Before every run, the **safety guard** checks the following. A run only submits when all of them are true:

- the website is on the allowed-sites list;
- live submits are switched on;
- the secret and domain are set;
- Laravel's QA test mode answers and is fully set up (inbox, QA mail server, sender, test phones, `qa_messages` table);
- **on a live server only:** the go-live blockers are confirmed and the site was approved with **Approve for live test**.

If any check fails, the run still walks the funnel in safe mode. It stops before the contact details are sent, and the report says why.

During a test run:

- Google Analytics, Google Ads and Meta hits are recorded and stopped, not sent.
- Zapier and other CRM calls are answered with a fake "success" and stopped.
- Kanda and Humm finance calls are stopped.
- Payment requests are stopped.
- On a **live** server, Google Tag Manager is stopped too. The report lists which events could not be checked because of this.
- If the page tries to send the test contact details anywhere other than the checked API (and the SMS code service), the tester stops it and reports a **CRITICAL** issue.
- No Playwright trace is saved for a test submit, because a trace would record the secret test email.
- If a Stripe live **secret** key (`sk_live_…` or `rk_live_…`) shows up in the browser, either in what the site sends or in what the page sends, the report adds a **Critical** issue: *"Stripe live secret key exposed in the browser"*. It says where the key was seen. The key itself is never stored, printed or shown; reports and logs show `sk_live_•••`. Nothing on the client's site is changed. This check runs in every test, safe mode included.

### What the dashboard shows during and after a test

- **Not tested (stopped before Submit):** the test went as far as it safely could and stopped just before sending the contact details. This replaces the old "Not tested yet" and "Not reached" wording.
- **Running...** shows in the "Last test" column and on the website page while a test runs.
- **Closing the page doesn't stop a test.** The server owns the test and saves its result; the page only shows progress. (The "Test all" queue on the list page still runs from the open page. If you close it, the test in progress finishes and is saved, and the rest of the queue doesn't start.)
- **Time limit:** a test still on "Testing..." after 60 minutes is stopped and marked *"Timed out"*, with the step it was on. Change the limit with `FUNNEL_TEST_TIME_LIMIT_MINUTES` in the main app's settings.
- **Test phone numbers** show as short labels such as "Number 1 (…9700)" and "Number 2 (…9700)", never as full numbers. That includes the dashboard, logs, saved reports and screenshots (phone boxes are covered). The AI only ever sees stand-in numbers from Ofcom's 07700 900xxx drama range.

---

## 4. Reading the QA Test Report

Click the verdict next to a funnel in the QA panel.

| Verdict | Meaning |
|---|---|
| `X issues found ❌` | Something Critical or Warning was found. See **Issues**: each one has the step, the request, a probable cause and a suggested fix. |
| `⚠️ Passed up to payment: payment NOT TESTED` | The funnel and the emails are fine. Payment is not tested yet (see section 5). **This is not a full pass.** |
| `⚠️ Passed up to the contact step: submit and payment NOT TESTED` | Safe mode, or the safety guard said no. Nothing was sent. |
| `ALL GOOD ✅` | Only possible once payment testing is switched on. |

The report has these parts:

- **Steps:** PASS or FAIL per step.
- **Emails (captured, never sent to the client)**, with these checks:
  - The owner email was created (Critical) and the admin copy (Cc) was there.
  - The customer email was created.
  - Each email shows the test name and the price, and its links work.
  - **Leak check:** each copy went to the QA inbox only (Critical).
- **Tracking seen, not sent:** every dataLayer event and every stopped tracking hit, with its step and whether it fired *once*, *more than once* or *not at all*. "Not at all" rows appear once the expected events for each funnel type are filled in, in `tester/src/qa/expectedEvents.ts`. That file is a template with commented examples, still to be filled in with whoever looks after tracking:
  ```
  boiler: [
    "dataLayer: funnel_step",   // a dataLayer.push({ event: "funnel_step" })
    "dataLayer: generate_lead",
    "ga: generate_lead",        // the GA4 hit
    "meta: Lead",               // the Meta pixel hit
  ],
  ```
  A name without `dataLayer:`, `ga:`, `ads:` or `meta:` in front may be seen anywhere.
- **Stopped:** counts of stopped tracking hits, CRM calls and finance calls, postcode lookups answered from saved addresses, and leaks stopped.

The same report is saved with every test in `funnel_reports` (`report.qa`).

---

## 5. Payment: not tested yet

Stripe test mode is the first dependency. Until Poornima confirms Stripe is on a **test** key on staging, every report says **payment NOT TESTED**, and that is not a pass. When it is confirmed, the tester types only Stripe's published test card, and only when the card form is on a `pk_test_` key.

We are also waiting to hear whether Kanda, Humm and Phoenix have sandboxes.

**Security note for Poornima:** the API currently sends Stripe **secret** keys (`sk_live_` / `sk_test_`) to the browser (`ac-checkout.js`). This should be fixed whatever happens with test mode. Until it is, every test that loads that script reports it as **Critical**.

---

## 6. Live sites: only after the blockers

Run full tests on **staging**. Live is a short smoke test only, and only after these three blockers are done:

1. The admin panel hides `is_test` leads from client lists.
2. The Zapier zaps ignore test leads (or the tester's Zapier stop is confirmed enough).
3. Reports and exports leave out `is_test` leads.

Then:

1. Set `WBT_QA_LIVE_BLOCKERS_CLEARED=true`.
2. Press **Approve for live test** for the one site.
3. Watch the run.

---

## 7. Clearing test data

In the QA panel, press **Clear test data**:

1. A **preview** shows how many rows per table would be deleted, and which tables are kept because they cannot be matched to the test email safely.
2. Press **Delete these** and confirm.
3. If anything changed since the preview, Laravel refuses. Preview again.

Only rows marked `is_test = 1` **and** carrying the secret test email are deleted. Laravel also deletes test data older than 30 days by itself, every night, through the `qa:clean-test-data` command.

---

## 8. Switching it on and off

- **Off in this app:** clear `WBT_QA_SECRET`, or set `WBT_ALLOW_LIVE_SUBMIT=false`. Every run is then safe mode.
- **Off in Laravel:** `QA_TEST_ENABLED=false`. This gives exactly today's behaviour. The QA API answers 404, so the tester's guard refuses every submit.

---

## 9. Whole-website design check

On a website page, under **Design check**, press **Check whole website design**, next to **Check landing page design**. It:

- finds the website's pages from `sitemap.xml`, or by following the site's own links when there is no sitemap. It stays on the same website and checks at most 30 pages.
- opens each page on mobile and desktop and checks, by code:
  - pages wider than the screen;
  - tap targets under 44 px and text under 14 px (mobile);
  - text that is cut off or overlapping;
  - broken images;
  - console errors;
  - broken links to the site's own pages.
- asks the AI to look at screenshots of the key pages (home, quote, contact…) and of pages with problems, up to 20 a check (`WBT_SITE_AI_REVIEW_MAX`). A page that hasn't changed reuses its last AI review.
- **never** clicks, fills in or sends anything. Forms can't be sent, and only page loads are allowed.

The results show under **Design check** in two groups: problems seen on several pages, and each page with its own notes and screenshots. These are notes only. **They never fail a test.** The check runs on the server, so you can close the page while it runs.

---

## 10. Pricing & conditions

Section **Pricing & conditions** on the website page checks the prices a quote form shows. **Only code decides whether a price is right, never the AI.**

- **With rules:** each funnel can have a rules file in `tester/pricing-rules/`. Start from `example.json`; the field list is in `pricing-rules.schema.json` and `README.md` there. For each path (the answers, in order), a rules file gives:
  - the expected price, with a tolerance and a format (for example `£1,250`);
  - the next step it should show;
  - how it should end;
  - the answers that must lead to a "sorry, we can't help" ending.

  **Run pricing check** walks the quote form once per path on desktop and shows one row per path: expected, actual, and Pass/Fail. A normal test whose answers follow a path is checked too. **A wrong price fails the test** and shows the expected and the actual price.
- **Without rules**, these are only marked **Suspicious**, never Fail:
  - a £0, £NaN or empty price;
  - a total that isn't the sum of its items;
  - the price going down after an option was added;
  - mobile and desktop showing different prices for the same answers.
- Prices shown only after the contact details are sent can't be seen in safe mode. Those paths show **Not tested** until they run as QA test submits on an allowed site.

No funnel has a real rules file yet. See "What's still needed" below.

---

## 11. Tests

From the `tester` folder, `npm test` runs all five test files:

| Command | What it checks |
|---|---|
| `npm run test:catalog` | every issue code has a full explanation (title, why, numbered steps, who, severity) with no secrets in it; every code used in the tester and the app is in the catalog (an unknown code fails the test); 33 real failure texts get the right code; safe mode is a state, not an issue |
| `npm run test:phone` | test numbers become labels ("Number 1 (…9700)"), and the AI's stand-in numbers |
| `npm run test:site` | the whole-website check on a dummy site with planted problems; nothing is sent; the AI review cache |
| `npm run test:pricing` | the price checks (wrong price fails, tolerance, format, disqualify, Suspicious notes, rules file choice), plus real walks over a dummy priced funnel |
| `npm run test:qa` | a full dummy QA run (below) |

`npm run test:qa` runs a full dummy QA run on this PC. It uses a dummy funnel, a fake Laravel QA API, and a fake AI and Twilio, and nothing leaves the PC. It checks:

- the allowed-sites list (a site not on it stays in safe mode, with the reason);
- the guard refusing;
- a full test submit;
- the postcode stub;
- the email checks;
- the tracking table, and the expected events;
- a planted leak (Critical);
- an email sent outside the QA inbox (Critical);
- a Stripe live secret key in the page's script (Critical, and the key is not in the report);
- that the secret and the test phone numbers never appear in logs, reports, files or AI input.

It ends by printing a sample QA Test Report.

The Laravel tests live on the `qa-test-mode` branch, under `tests/Feature/QaTestMode/`:

- `QaTestModeTest.php` needs no database.
- `ControllersReachOwnerTest.php` covers all 12 quote controllers. It needs `QA_TEST_DB=true` and `QA_TEST_CLIENT_ID` on a staging copy.

---

## 12. Pilot plan

1. Poornima reviews the branch (or the copy in `qa-test-mode/laravel/`), runs the migration and the tests on **staging**, and sets the QA env values there.
2. Fill in section 2, then run **one** funnel on staging and read its report.
3. Run every funnel type on staging.
4. Confirm Stripe test mode, which unlocks payment testing.
5. Clear the three blockers, then run a live smoke test on one approved site with someone watching.

---

## 13. What's still needed

- **From Poornima:** the review and staging run of the Laravel part, the QA env values, Stripe test mode, and the three live blockers.
- **Pricing (pilot funnel):** for one funnel:
  - its URL;
  - a few answer paths, each with its expected price, tolerance and how the price is written;
  - which line on the page is "the" price (for example "Total");
  - what each path's next step should show;
  - which answers must disqualify, and the message shown then.
- **Tracking:** the expected events per funnel type, for `tester/src/qa/expectedEvents.ts`.
- **Known-issue memory:** run `migrations/add_funnel_known_issues.sql` once in the Supabase SQL Editor. Until then, **Mark as known** is off and the pages say so; everything else works.

---

## 14. Every issue explains itself

All issue types live in one file: `tester/src/issueCatalog.ts`. Each has a code (for example `OTP_LIMIT`, `EMAIL_LEAK`, `PRICE_MISMATCH`) and:

- a plain title;
- **Why this happened**;
- **What to do**, as numbered steps;
- **Who does it**: You, Poornima (Laravel), the client's website, or a tester bug (us);
- a severity: Critical, Warning or Info.

The website page, the QA panel, the report, the whole-website design check and the summary page all read the same catalog. `npm run test:catalog` fails if any code is used without a catalog entry.

**1 issue found** (in the QA verdict table and in the report) is a link: it opens the report at its issue list.

**Not tested (stopped before Submit)** is a state, not an issue. It is not counted as an issue, and is not shown as "Not tested yet" or "Not reached". The same goes for a test you stopped yourself.

---

## 15. Known issues (Mark as known)

Open an issue on the website page and press **Mark as known**. You can add a note, and a **Quiet until** date.

- A known issue stays visible, but grey, and it doesn't change the funnel's or the website's status ("Known issue · quiet").
- It is remembered per website, device and issue code, plus a fingerprint of its details.
- It becomes active again by itself when its details change (for example a different button or page), or when the **Quiet until** date has passed.
- **Make active again** removes the mark straight away.
- The **Active / Known / All** tabs filter the issue lists.

Stored in the Supabase table `funnel_known_issues` (`migrations/add_funnel_known_issues.sql`).

---

## 16. All websites summary

**Funnel Test → All websites summary** (`/funnel-test/summary`) lists every website with:

- its active issues (Info notes aren't counted);
- its known issues;
- whether it is ready for a real test, with the red checklist items.

Click a count to see the issues or red items with who does each. Open the website page to mark issues as known. The page never runs a test.

## 17. Full QA report

On each website page, **Full QA report** puts everything in one place. **Run full QA check** checks the website's pages, then tests each quote funnel one at a time. Keep the page open until it ends. **Save as HTML** downloads the same report as one file to share.

The report has:

- **Pages checked, and pages not checked.** Every page found in sitemap.xml or through links on the checked pages. Each page that was not opened has its reason: over the page limit, not in sitemap.xml, a file, an admin, login or checkout page, or the check was stopped.
- **Quote form, step by step.** PASS, FAIL or NOT CHECKED for each test: every step and Next, empty required fields, wrong email or phone, Back keeps the answers, Submit, double submit, results page buttons, emails, and saved in the admin dashboard.
- **Prices.** The product prices the funnel's API sent against the prices on the page, and the step where a price first shows.
- **Bugs, Not checked, and What to fix first.**

The empty-field, wrong-detail and Back checks run only in safe mode, at the contact step. While they run, the tester blocks every request that could send something, so no lead is created. "Saved in the admin dashboard" is always NOT CHECKED for now: look in the Laravel dashboard.

### Which price is correct

By default, a page price different from the API is marked **SUSPICIOUS**. Once the API (the Laravel dashboard) is confirmed as the correct price, set this in `tester/.env.local` and restart the tester. A different price then FAILS the test:

```
WBT_PRICE_SOURCE=api
```

Only products the page really shows are compared. The rest of the API's products are counted under Not checked. Pricing rules files (section 10) still work as before.
