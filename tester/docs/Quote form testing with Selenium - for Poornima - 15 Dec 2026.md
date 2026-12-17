# Test submits on the funnels without messaging the client

**For:** Poornima, and the Claude Code session she gives this file to.
**From:** A. Rahul (We Build Trades), 15 Dec 2026 (version 2).
**Status:** plan only. Nothing is built yet.

---

## 0. How to use this file (Claude, read this first)

1. Read this whole file before doing anything.
2. Ask Poornima the **open questions in section 11** first. Details marked **(to confirm)** are not known yet. Do not guess them.
3. Start with **Phase 0 (section 10): a read-only list of every place the code sends a message.** Show it to Poornima before changing any code.
4. Build one phase at a time. At the end of each phase, show what was built and how to check it. Then **stop and wait** for her go-ahead.
5. Follow the **hard rules in section 3** at every step.
6. Write all messages, reports and test failure messages in plain, simple English.
7. Never put passwords, API keys, tokens or the test secret in code, in this file or in a commit. Read them from environment variables.

---

## 1. Where we are today

- **We Build Trades** is a UK agency. It builds websites for trades businesses: boilers, solar, EV chargers, air conditioning, heat pumps and more.
- **The quote form / funnels** are built in **Laravel**. A visitor answers steps, sees products and prices (from pricing APIs), then books or buys. Some clients use a **separate PHP quote form server** **(which ones: to confirm)**.
- **Poornima has already built a testing tool.** It:
  - opens the funnel pages and clicks through every step;
  - fills in every detail automatically, including the **dummy bank details** everyone uses for testing;
  - handles OTP with the **two phone numbers the company bought** for testing.
  - **(to confirm:** what it is built with: Selenium, Playwright, Puppeteer or something else.)
- **The problem:** when the tool presses **Submit** (a purchase or a booking), the **owner and admin of that client's website get the message**, just like for a real customer.
- **What we want:**
  - a test submit runs end to end, exactly like a real one;
  - every message is **really created**, with the same template and data, so we can check it is right;
  - **but it goes to a company test inbox, not to the client's owner or admin;**
  - and the tool checks automatically that each message was created correctly.

## 2. Is Selenium the answer? (the owner suggested Selenium)

**Selenium can help, but it can't fix the message problem by itself.**

- **What any browser tool can do** (Selenium, Playwright, Poornima's tool): open pages, click, fill in forms, press Submit, check the screen, take screenshots.
- **What no browser tool can do:** control what the **server** does after Submit. The emails and SMS to the owner and admin are sent by the Laravel app on the server. The browser never sees them.
- A browser tool *can* block the Submit request. But then nothing reaches the server, so **no message is created at all**, and we can't test it. So blocking is not the answer either.
- **So the fix lives in Laravel:** a **QA test mode**. When the server sees a test submit, it builds every message as normal, then sends it to the company test inbox instead of the real people, and keeps a copy the tests can read.

**Where Selenium fits:**
- **If Poornima's tool is already Selenium:** keep it. Add the "check the messages" step (section 7).
- **If it is built on something else and works well:** there is no need to rewrite it. Moving to Selenium would not change the message problem. Use Selenium only if the owner wants one standard tool. It is a good, well-known choice: Python or PHP (`php-webdriver`), headless Chrome, and it runs on a server in Docker.
- Either way, the **browser part already exists**. The new work is (1) test mode in Laravel and (2) a step that checks the captured messages.

## 3. Hard rules (never break these)

1. **Staging first.** Test mode is built and proven on staging before any test submit on a live client website.
2. **Fail closed.** If a submit is marked as a test and any message can't be routed to the test inbox, **block that message** and log an error. Never let it fall through to the real owner or admin.
3. **A secret, not a guess.** Only a submit carrying the correct secret (section 4) is a test. Normal customers can never switch test mode on by accident.
4. **No side effects for the client.** A test lead must not:
   - appear in the client's lead list or reports;
   - go to their CRM (e.g. HighLevel) or trigger CRM workflows;
   - send ad conversions (Google Ads, Meta);
   - reach a finance lender;
   - take a real payment;
   - block a real booking slot in the installer's calendar.

   (Section 5 lists each one.)
5. **Mark and clean up.** Every test lead is saved with `is_test = 1` and deleted after 30 days **(period: to confirm)**.
6. **One live site at a time, slowly.** Live test submits only on agreed pilot sites first, never in loops or parallel runs, and stop at the first firewall sign.
7. **No secrets in code.** The test secret, API keys and inbox logins live in environment variables. `.env` stays out of git.
8. **Don't run browsers on office PCs without checking first.** On 3 Nov 2026, hidden Edge starts on company PCs caused Windows account lockouts. Run in Docker or on a server, and use headless Chrome only.

## 4. How the server knows a submit is a test

Use a **test identity** that the tool already fills in. Nothing needs to change in the browser.

- **Email:** `qa+<SECRET>@<company QA domain>` **(domain: to confirm)**. `SECRET` is a long random value stored in the server's `.env` as `QA_TEST_SECRET`.
- **Phone:** one of the two company test numbers, stored in `.env` as `QA_TEST_PHONES`.
- **Rule on the server:** a submit is a test only when the email's secret matches (compare with `hash_equals`) **and** the phone is one of the test numbers.
- Change the secret if it ever leaks. If someone outside learned it, the worst case is that their own submit is treated as a test.

Why this way:
- It works for every funnel, inside iframes, and with any browser tool.
- The flag is saved **on the lead itself** (`is_test`), so queued jobs that send messages later still know it is a test.

Second option **(if Poornima prefers)**: open the funnel with `?qa=<SECRET>`. Laravel stores it in the session and copies it onto the lead. This needs session cookies to work inside the iframe, so the test identity is simpler.

Don't use a custom HTTP header from the browser. Extra headers on cross-site requests trigger CORS checks and can break third-party scripts on the page.

## 5. What test mode does, channel by channel

| What happens on a real submit | On a test submit |
|---|---|
| Lead / booking saved | Saved with `is_test = 1`; hidden from the client's lists, reports and exports |
| Email to the website owner | Built as normal, **sent to the QA inbox instead**; copy stored in `qa_messages` |
| Email to the admin | Same: QA inbox + copy |
| Email to the customer | Same: QA inbox + copy (it already goes to the test address) |
| SMS / WhatsApp to the owner or admin | Text built as normal; **not sent to them**. Stored in `qa_messages`; optionally sent to one of the company test numbers |
| OTP SMS to the customer | Normal (it already goes to the company test numbers) |
| CRM push (e.g. HighLevel) / webhooks | Skipped, or sent to a test pipeline **(to confirm)**; stored in `qa_messages` |
| Ad conversions sent from the server (Google Ads, Meta) | Skipped |
| Payment / bank details | Provider's **sandbox / test mode**, never the live account **(to confirm how the dummy bank details work today)** |
| Finance application to a lender | Skipped or sandbox **(to confirm)** |
| Calendar booking | Test slot, or cancelled straight away **(to confirm)** |

**Important:** if the owner and admin messages are sent by **another system** (for example a HighLevel workflow fired when the lead arrives), Laravel can't stop them. Then the test lead must not reach that system, or that system must filter on a "test" tag. Phase 0 finds this out.

## 6. How to build test mode in Laravel (Claude: adapt to the real code)

### 6.1 Phase 0: find every send (read-only)

Search the quote form repo, and the separate PHP server if it is in scope, for every place that sends something out:

- `Mail::`, `->notify(`, `Notification::send`, `Notification::route`, mailables, notification classes and their `via()` methods
- SMS / WhatsApp SDKs or `Http::` calls to SMS, CRM, webhook, payment, finance or ad-conversion APIs
- queued jobs, events and listeners that send any of the above
- scheduled commands that send reminders or follow-ups (these could still message the client days later)

Make a table: file:line, channel, recipient (owner / admin / customer / other), sent now or queued, how test mode will handle it. Show it to Poornima before any change.

### 6.2 One place that decides

```php
// app/Support/QaTest.php
final class QaTest
{
    public static function isTestSubmit(?string $email, ?string $phone): bool
    {
        $secret = (string) config('qa.secret');            // from QA_TEST_SECRET
        if ($secret === '' || $email === null) return false;
        if (!preg_match('/^qa\+([^@]+)@/i', $email, $m)) return false;
        $phones = config('qa.phones', []);                 // from QA_TEST_PHONES
        return hash_equals($secret, $m[1])
            && in_array(self::normalisePhone($phone), $phones, true);
    }

    public static function inbox(): string { return config('qa.inbox'); } // QA mailbox
}
```

Set `is_test` once, where the lead or booking is created:
`$lead->is_test = QaTest::isTestSubmit($data['email'] ?? null, $data['phone'] ?? null);`

Add the column with a migration, and add a scope so client lists, reports and exports leave test leads out.

### 6.3 Notifications: SMS and others stopped, mail marked

The simple rule: **all mail goes through one mail listener (6.4)**, and **everything else is stopped and captured here**.

Every notification about a lead extends one base class that carries the lead and marks its mail:

```php
// app/Notifications/LeadNotification.php
abstract class LeadNotification extends Notification
{
    public function __construct(public Lead $lead) {}

    protected function mail(): MailMessage          // use this in every toMail()
    {
        $m = new MailMessage;
        if ($this->lead->is_test) {
            $m->withSymfonyMessage(fn ($email) => $email->getHeaders()
                ->addTextHeader('X-QA-Test', (string) $this->lead->id));
        }
        return $m;
    }
}
```

Recent Laravel versions let a `NotificationSending` listener return `false` to cancel a notification (check the repo's Laravel version):

```php
// app/Listeners/QaRouteNotifications.php
use Illuminate\Notifications\Events\NotificationSending;

public function handle(NotificationSending $event): bool
{
    $lead = $event->notification->lead ?? null;
    if ($lead === null) {
        Log::warning('QA: notification not linked to a lead', [get_class($event->notification)]);
        return true;                                  // Phase 0 must leave none of these
    }
    if (!$lead->is_test) return true;                 // real lead: send as normal
    if ($event->channel === 'mail') return true;      // mail: the mail listener (6.4) redirects it

    QaMessage::capture($lead, $event->channel, $event->notifiable, $event->notification);
    // capture() renders the text (toSms / toWhatsApp / toArray ...) and stores it
    // with the channel and the ORIGINAL recipient in qa_messages.
    return false;                                     // never to the real owner/admin
}
```

Mailables (not notifications) for a lead add the same `X-QA-Test` header through their `headers()` method when `$lead->is_test`.

### 6.4 Every mail: redirect to the QA inbox

Every mail, whether from a notification or `Mail::`, passes the `MessageSending` event just before it goes out. Returning `false` cancels it; changing the recipients redirects it. The mail stays exactly as built, so the content check is real, and it is really delivered (to the QA inbox), so delivery is tested too.

```php
use Illuminate\Mail\Events\MessageSending;

public function handle(MessageSending $event): bool
{
    $email  = $event->message;                       // Symfony\Component\Mime\Email
    $marked = $email->getHeaders()->get('X-QA-Test') !== null;
    // Safety net: an owner/admin mail about a test lead usually contains the
    // customer's email, so the secret test address in the body also counts.
    $secret = 'qa+' . config('qa.secret') . '@';
    $inBody = config('qa.secret') !== ''
        && str_contains((string) $email->getTextBody() . (string) $email->getHtmlBody(), $secret);

    if (!$marked && !$inBody) return true;           // real mail: send as normal

    QaMessage::captureMail($email);                  // copy with the ORIGINAL to/cc/bcc
    $email->to(QaTest::inbox());                     // replace all recipients
    $email->getHeaders()->remove('Cc');              // clear every other recipient
    $email->getHeaders()->remove('Bcc');
    return true;                                     // sent, but only to the QA inbox
}
```

Queued mail keeps its headers, so this also works in queue workers. If a test mail is marked but `qa.inbox` is empty, return `false` and log an error (fail closed).

### 6.5 SMS, CRM, webhooks, payments

Put each outside service behind one small class (for example `SmsSender`, `CrmClient`). Each one checks `$lead->is_test` first:
- **SMS / WhatsApp:** store in `qa_messages`; optionally send to a company test number.
- **CRM / webhooks / ad conversions:** skip and store.
- **Payment / finance:** use the sandbox keys **(to confirm)**.

### 6.6 Where the tests read the captured messages

Store captured messages in a `qa_messages` table:
- `lead_id`, `lead_ref`, `channel` (mail, sms, whatsapp, crm ...), `to_role` (owner, admin, customer, other), `original_recipient`, `sent_to` (`qa` when it went to the QA inbox/number or was held back, `real` otherwise), `subject`, `body_text`, `body_html`, `created_at`
- `to_role` comes from comparing the original recipient with the client's owner and admin contacts **(where these are stored: to confirm)**.

Add a read-only endpoint the test tool can call: `GET /qa/messages?lead_ref=...`. It is protected by a separate token (`QA_API_TOKEN`) and only returns test leads.

On staging, also set the mailer to a mail catcher (**Mailpit**: free, self-hosted, with a web page and an API) or use `Mail::alwaysTo(...)`. That way nothing can escape from staging at all.

## 7. The test tool after Submit (Selenium example)

Poornima's tool already does the clicking. Add this step after Submit. Shown in Python + Selenium; convert it to her tool's language if needed.

```python
import os, time, requests

def expected_messages(funnel_id):
    # per funnel, from config/messages/<funnel>.yaml (to confirm per funnel)
    return [
        {"channel": "mail", "to_role": "owner",    "subject_has": "New booking"},
        {"channel": "mail", "to_role": "admin",    "subject_has": "New booking"},
        {"channel": "mail", "to_role": "customer", "subject_has": "Thank you"},
        {"channel": "sms",  "to_role": "owner",    "body_has": "New booking"},
    ]

def check_messages(lead_ref, funnel_id, details):
    url = os.environ["QA_API_URL"] + "/qa/messages"
    headers = {"Authorization": "Bearer " + os.environ["QA_API_TOKEN"]}
    msgs = []
    for _ in range(12):                      # queued messages can take a moment
        msgs = requests.get(url, params={"lead_ref": lead_ref},
                            headers=headers, timeout=10).json()
        if len(msgs) >= len(expected_messages(funnel_id)):
            break
        time.sleep(5)
    problems = []
    for exp in expected_messages(funnel_id):
        hit = [m for m in msgs if m["channel"] == exp["channel"]
               and m["to_role"] == exp["to_role"]]
        if not hit:
            problems.append(f"No {exp['channel']} to the {exp['to_role']} was created.")
            continue
        m = hit[0]
        for key in ("subject_has", "body_has"):
            if key in exp and exp[key] not in (m.get("subject", "") + m.get("body_text", "")):
                problems.append(f"{exp['to_role']} {exp['channel']}: missing '{exp[key]}'.")
        for value in (details["name"], details["product"], details["price"]):
            if value not in m.get("body_text", ""):
                problems.append(f"{exp['to_role']} {exp['channel']}: missing '{value}'.")
        if m["sent_to"] != "qa":
            problems.append(f"DANGER: {exp['to_role']} {exp['channel']} went to a real recipient.")
    return problems
```

What each test checks after Submit:
1. The success or thank-you page shows, with a reference number.
2. **Every expected message was created** (owner, admin and customer, by email and SMS) with the right name, product, price, date and reference.
3. **Nothing went to a real recipient:** every row says `sent_to = qa`. Any other value is a red alert that stops all live tests.
4. The lead is saved with `is_test = 1` and doesn't show in the client's lead list.

Selenium setup basics (if Selenium is used): `webdriver.Chrome` with `--headless=new`, `WebDriverWait` instead of sleeps, a screenshot on failure, and one live site at a time with a pause between sites.

## 8. Proof that test mode is safe (before any live test submit)

On staging, with the mailer set to Mailpit:
1. Submit **as a normal customer** (no secret): owner and admin messages are created as normal. (Real behaviour still works.)
2. Submit **with the test identity**: owner and admin get nothing; the QA inbox and `qa_messages` have every message.
3. Submit with the **right email but the wrong secret**: treated as a normal customer. (No accidental test mode.)
4. **Break the routing on purpose** (unlink one notification from its lead): the message is blocked and an error is logged. (Fail closed.)
5. **Queued and scheduled messages** (reminders, follow-ups) for a test lead are also caught.
6. The test lead is not in the client's lists, the CRM, the ad conversions or the calendar.

Only when all six pass: one live pilot site, one test submit, with the person who looks after that client watching. Then the next site.

## 9. Later (optional): price and API checks

Once test submits are safe, the same tool can also check prices:
- call the pricing APIs directly and compare them with approved "golden" prices;
- check that the price on screen equals the API price for the same answers;
- check that product pictures load (on 14 Dec 2026, 5 live forms showed an empty picture: `86.jpg` returned 404).

Do this only after sections 4–8 are done.

## 10. Phases (build in this order; stop after each one)

| Phase | Build | Done when |
|---|---|---|
| 0. Find every send | Read-only list from section 6.1, including whether owner/admin messages come from Laravel, the PHP server or another system | Poornima confirms the list is complete |
| 1. Test identity + `is_test` | `QaTest`, migration, scope, settings | a test submit on staging is saved with `is_test = 1`; a normal one is not |
| 2. Message routing | listeners (6.3, 6.4), SMS/CRM/payment wrappers (6.5), `qa_messages`, fail-closed logging | all six checks in section 8 pass on staging |
| 3. Read API + tool check | `/qa/messages` endpoint; the "check messages" step in Poornima's tool (section 7); expected messages per funnel | the tool reports pass/fail per message for every funnel on staging |
| 4. Live pilot | one agreed live site, one test submit, watched | the client's owner and admin got nothing; the QA inbox has everything |
| 5. Roll-out | other live sites, one at a time; weekly run; plain-English report | one clear report per run |

## 11. Open questions (ask Poornima before starting)

1. What is the current testing tool built with (Selenium, Playwright, Puppeteer, other), and where does it run?
2. Which messages go out on Submit (email, SMS, WhatsApp, other), and to whom (owner, admin, customer, others)?
3. Are any of them sent by another system (HighLevel workflows, the PHP server, a third-party booking tool) rather than Laravel?
4. Laravel version, queue setup, and how notifications are sent today.
5. How do the dummy bank details work on live today? Is the payment / direct-debit provider in sandbox for these?
6. Is there finance (lender) or a calendar booking in any funnel?
7. Which QA inbox (company mailbox) should test messages go to?
8. Is it OK to add an `is_test` column and a `qa_messages` table?
9. Staging URL for the funnels, and can staging use Mailpit?
10. Which live pilot site, and who watches the first live test submit?
11. Does the owner want Selenium as the standard even if the current tool is built on something else?

## 12. What not to do

- Don't test-submit on a live site before every check in section 8 passes on staging.
- Don't block the Submit request in the browser to "avoid messages": then nothing is created and nothing is tested.
- Don't send test messages to the client's owner or admin, not even "marked as test".
- Don't let a message that can't be routed fall back to the real recipient: block it.
- Don't put the test secret in the tool's code or in git. Read it from the environment.
- Don't run live test submits in parallel, in loops or as retries.
- Don't change client websites to make a test pass.
