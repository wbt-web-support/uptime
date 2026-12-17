# QA test mode (proposal for review)

**Status:** local branch `qa-test-mode`, made from `origin/main` (289cce7). Not pushed, not deployed.
For Poornima to review, test on staging and deploy.

Test the quote forms end to end **without the client's owner or admin getting anything**.
Every email of a test submit is really built, then sent **only to the QA inbox** through a
separate mailer, and a copy is kept so the Funnel Tester can check it.

Everything lives in this folder. No controller, model, mail template or existing data is changed.
Outside this folder there is one line in `config/app.php` (the provider) and two migrations that
run from this folder: a new `qa_messages` table, and an `is_test` column (default 0) on the lead,
booking and payment tables.

With `QA_TEST_ENABLED=false` (the default) everything here does nothing.

## How a test is recognised (no controller edits)

| Signal | How |
|---|---|
| (a) Test identity in the submit | The data contains the secret email `qa+<SECRET>@<domain>` (optionally `qa+<SECRET>-<RUNID>@<domain>`) **and** a test phone from `QA_TEST_PHONES`. Also found inside JSON text such as `quotedata`. |
| (b) A test lead is loaded | Later steps only send `record_id` / `record_Id` / `recordid` / `save_quote_recordid`. When the controller loads that row and it has `is_test = 1`, the request is a test. API requests only, so admin pages are never affected. |
| (c) A lead is created in a test request | The new row is saved with `is_test = 1` (also payment and booking rows). |
| (d) Body safety net | The secret email in an email's recipients, subject or body = test, even without the phone. |

The flag is reset at the start and end of every request (and on Octane's request event, if Octane is ever added).

## What happens to a test email

- It is **cancelled** on the client's SMTP (the per-client `Config::set` SMTP is never used for it).
- To, Cc, Bcc and Reply-To are replaced by the QA inbox, the sender by `QA_MAIL_FROM`, and it is sent through the `qa` mailer (Mailpit on staging).
- The content is unchanged. Headers added: `X-QA-Test`, `X-QA-Run`, `X-QA-Original-To`, `X-QA-Original-Cc`, `X-QA-Original-From`.
- A copy goes to `qa_messages`.
- **Fail safe:** if anything goes wrong with a test email (no inbox, no qa mailer, an error), it is **blocked**. If the check itself fails on a real email, the real email is sent as today.

## Other parts

| Part | What it does |
|---|---|
| Stripe | A test request may only create a PaymentIntent (`/api/payment/create`) with a Stripe **test** key (`sk_test_…`); otherwise it answers 409. `QA_REQUIRE_STRIPE_TEST_KEY=true` applies this to every request (use on staging). |
| Postcode stub | `QA_POSTCODE_STUB=true` (staging only): the paid 3xsoftware lookup is answered from `postcodes/SW1A1AA.xml` and `postcodes/EC1A1BB.xml`. Other postcodes get an error, never a paid call. |
| API for the Funnel Tester | `GET /api/qa/status`, `GET /api/qa/messages?run=<RUNID>`, `POST /api/qa/test-data/preview`, `POST /api/qa/test-data/delete`. Need `Authorization: Bearer <QA_API_TOKEN>`; otherwise 404. The secret is replaced by ••• in every answer. |
| Clear test data | Preview first (counts per table and a token), then delete with that token. Refused if the rows changed since the preview. Deletes only rows with `is_test = 1` **and** the secret test email. Tables without an email column are kept and listed. |
| Daily cleanup | `php artisan qa:clean-test-data` (`--dry-run` to only count) deletes test rows and email copies older than `QA_CLEANUP_DAYS` (30). Scheduled daily at 03:30, **needs cron** running `php artisan schedule:run` every minute. |

## Settings (.env)

```
QA_TEST_ENABLED=false
QA_ENVIRONMENT=staging
QA_TEST_SECRET=
QA_TEST_EMAIL_DOMAIN=
QA_TEST_PHONES=
QA_TEST_INBOX=
QA_MAIL_TRANSPORT=smtp
QA_MAIL_HOST=
QA_MAIL_PORT=1025
QA_MAIL_USERNAME=
QA_MAIL_PASSWORD=
QA_MAIL_ENCRYPTION=
QA_MAIL_FROM=
QA_TEST_STORE_COPIES=true
QA_API_TOKEN=
QA_POSTCODE_STUB=false
QA_REQUIRE_STRIPE_TEST_KEY=false
QA_CLEANUP_DAYS=30
```

- `QA_TEST_SECRET`: at least 16 letters and numbers (shorter keeps test mode off). Generate a new random one; never commit it.
- `QA_API_TOKEN`: at least 24 characters, the same value goes into the Funnel Tester's `tester/.env.local`.
- After changing `.env` on a server that caches config: `php artisan config:clear`.

## Staging checklist

1. Deploy the branch to staging. Run `php artisan migrate` (adds `qa_messages` and the `is_test` columns).
2. Set the settings above with `QA_TEST_ENABLED=true`, `QA_MAIL_HOST` = Mailpit, `QA_POSTCODE_STUB=true`, `QA_REQUIRE_STRIPE_TEST_KEY=true`.
3. Stripe test mode for the test client: `client_stripe_info.stripe_mode = 0` with its `pk_test` and `sk_test`; `STRIPE_PAY_CLIENT_SECRET` = a test key.
4. Add cron: `* * * * * php /var/www/html/artisan schedule:run`.
5. Run the tests (below). Then run the Funnel Tester against staging.

## Tests

```
php artisan test tests/Feature/QaTestMode/QaTestModeTest.php        # no database needed
QA_TEST_DB=true QA_TEST_CLIENT_ID=<id> php artisan test tests/Feature/QaTestMode/ControllersReachOwnerTest.php
```

The second file needs a copy of the staging database. It checks each of the 12 mail controllers
(normal submit still reaches the owner; test submit only reaches the QA inbox) and that
v2 forgot-password sends nothing. Each test is rolled back. If a route needs more fields, the
failure message shows its response: adjust that route's payload at the top of the file.

## Before ANY live test run (blockers)

- [ ] The admin panel (Livewire app) hides `is_test = 1` leads in every list, count and dashboard.
- [ ] Every client's Zapier zaps ignore or re-route test leads (the front end calls them from the browser).
- [ ] Every report or export leaves out `is_test = 1`.

## Not covered by this block

- Zapier, LeadsHub (HighLevel) calls are made by the **funnel front end in the browser**, not by Laravel.
  The Funnel Tester blocks them on test runs; the zaps themselves are blocker 2 above.
- The front end's own `create-stripe.php` uses whatever Stripe key the page chose: safe only with `stripe_mode = 0`.
- **Security (separate):** the Stripe settings API sends secret keys (`sk_live` / `sk_test`) to the browser (ac-checkout.js reads `stripe_sk`). Please stop that and rotate the keys.
