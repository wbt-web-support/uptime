# Laravel QA test mode: copy for the quote API

This folder is a copy of the Laravel QA test mode package. The original lives in the quote API repo, on the local branch `qa-test-mode`, which is not pushed. That branch is unchanged.

The copy is kept here so the Funnel Tester and the Laravel side stay together. Poornima (the repo owner) reviews it, tests it on staging and deploys it. Nothing here runs inside this Next.js project.

| Path here | Goes to (in the Laravel project) |
|---|---|
| `app/QaTestMode/` | `app/QaTestMode/` (the whole folder, including `migrations/` and `postcodes/`) |
| `tests/Feature/QaTestMode/` | `tests/Feature/QaTestMode/` |
| `config/app.php.patch` | one line added to `config/app.php` (see step 2) |

The full explanation for the developer is in `app/QaTestMode/README.md`. It covers how it works, the safety rules, the blockers and the Stripe note.

## 1. Copy it in

From the Laravel project root, on a new branch:

```
cp -r <this repo>/qa-test-mode/laravel/app/QaTestMode app/
cp -r <this repo>/qa-test-mode/laravel/tests/Feature/QaTestMode tests/Feature/
```

## 2. Switch the package on

Add one line to `config/app.php` under `providers`, right after `RouteServiceProvider`:

```php
App\QaTestMode\QaTestModeServiceProvider::class, // QA test mode: separate block, see app/QaTestMode/README.md
```

Or apply the patch: `git apply <this repo>/qa-test-mode/laravel/config/app.php.patch`.

No controller is changed.

## 3. Run the migrations

```
php artisan migrate
```

This makes two changes:

- It creates the `qa_messages` table.
- It adds a boolean `is_test` column (default false) to the lead tables. This only adds columns; `down` removes them again.

## 4. Env vars (`.env` on staging)

| Variable | Default | What it is |
|---|---|---|
| `QA_TEST_ENABLED` | `false` | Master switch. `false` gives exactly today's behaviour. |
| `QA_ENVIRONMENT` | `staging` | `staging` or `live`. The tester is stricter on live. |
| `QA_TEST_SECRET` | empty | 16+ letters and numbers. The same value goes in the tester's `WBT_QA_SECRET`. Never share it. |
| `QA_TEST_EMAIL_DOMAIN` | empty | Domain of the test email `qa+SECRET-RUN@domain`. Same as `WBT_QA_EMAIL_DOMAIN`. |
| `QA_TEST_PHONES` | empty | The test phone numbers, comma separated (the tester's pool numbers). |
| `QA_TEST_INBOX` | empty | The QA inbox. The only address test emails are sent to. |
| `QA_MAIL_TRANSPORT` | `smtp` | Transport of the separate QA mailer (for example Mailpit). |
| `QA_MAIL_HOST` | empty | QA mail server host. Never the client's SMTP. |
| `QA_MAIL_PORT` | `1025` | QA mail server port. |
| `QA_MAIL_USERNAME` | empty | QA mail server username, if it needs one. |
| `QA_MAIL_PASSWORD` | empty | QA mail server password, if it needs one. |
| `QA_MAIL_ENCRYPTION` | empty | QA mail server encryption, if it needs one. |
| `QA_MAIL_FROM` | empty | Sender address for test emails. |
| `QA_TEST_STORE_COPIES` | `true` | Save a copy of each test email in `qa_messages`. |
| `QA_API_TOKEN` | empty | 24+ characters. The same value goes in the tester's `WBT_QA_API_TOKEN`. |
| `QA_POSTCODE_STUB` | `false` | `true` on staging: test leads get saved addresses for AA90 1XX, SW1A 1AA and EC1A 1BB. |
| `QA_REQUIRE_STRIPE_TEST_KEY` | `false` | `true`: refuse Stripe payments unless the key is `sk_test_`. |
| `QA_CLEANUP_DAYS` | `30` | Test leads and copies older than this are deleted every night. |

## 5. Run its tests on staging

```
php artisan test tests/Feature/QaTestMode/QaTestModeTest.php
```

This file has 16 tests and needs no database.

```
QA_TEST_DB=true QA_TEST_CLIENT_ID=<a staging client id> php artisan test tests/Feature/QaTestMode/ControllersReachOwnerTest.php
```

This file checks the 12 quote controllers. For each one:

- a normal submit still reaches the owner;
- a test submit reaches only the QA inbox.

It runs inside a database transaction and rolls back, so use a staging copy and never live.

Then check `/api/qa/status` with the token:

```
curl -H "Authorization: Bearer $QA_API_TOKEN" https://<staging>/api/qa/status
```

It should show `enabled: true`, `inbox_set: true`, `qa_mailer_set: true` and `messages_table: true`.

## 6. Notes

- These files were syntax-checked but **not run**: there was no PHP on the PC where they were written. Run step 5 before trusting them.
- Do not deploy to live before the three go-live blockers are done. They are in `README-QA-TEST-MODE.md` at the root of this repo.
