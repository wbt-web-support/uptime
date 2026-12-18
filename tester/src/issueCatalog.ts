/**
 * The issue catalog: ONE place that explains every issue the Funnel Tester can raise.
 *
 * Every issue the tester shows carries a code from this catalog. The dashboard looks the
 * code up to show:
 *   - a plain title,
 *   - "Why this happened" (one or two simple sentences),
 *   - "What to do" (numbered steps),
 *   - "Who does it" (you, Poornima, the client's website, or a tester bug),
 *   - a severity.
 * test/issueCatalog.test.ts fails when any code used in the tester or the dashboard has
 * no entry here, so nothing is ever shown without an explanation.
 *
 * This file has no imports on purpose: the tester and the dashboard (Next.js) both use it.
 * Never put secrets, codes or phone numbers in the texts below.
 */

export type IssueWho = "me" | "poornima" | "client" | "tester";
export type IssueSeverity = "Critical" | "Warning" | "Info";
/** For the colours the dashboard already uses: whose side the problem is on */
export type IssueArea = "website" | "tester" | "setup" | "unclear" | "stopped";

export interface CatalogEntry {
  title: string;
  why: string;
  steps: string[];
  who: IssueWho;
  severity: IssueSeverity;
  area: IssueArea;
  /** A state, not a problem (e.g. safe mode stopping on purpose): never counted as an issue */
  notAnIssue?: boolean;
}

export const WHO_LABEL: Record<IssueWho, string> = {
  me: "You",
  poornima: "Poornima (Laravel)",
  client: "The client's website",
  tester: "Tester bug (us)",
};

const e = (who: IssueWho, area: IssueArea, severity: IssueSeverity, title: string, why: string, steps: string[], notAnIssue?: boolean): CatalogEntry => ({
  title,
  why,
  steps,
  who,
  severity,
  area,
  ...(notAnIssue ? { notAnIssue } : {}),
});

const RUN_AGAIN = "Run the test again.";
const OPEN_STEPS = "Open \"Step by step\" for this device and look at the last step's screenshot.";

export const ISSUE_CATALOG = {
  // ---------------------------------------------------------------- states, not issues
  SAFE_MODE_STOPPED: e("me", "stopped", "Info", "Stopped before submit (safe mode)",
    "Safe mode is on, so the tester filled in the form but didn't send the contact details. No lead was created and no SMS code was asked for.",
    ["Nothing to fix: this is how safe mode works.", "To test the rest, make every item in \"Ready for real test?\" green, then press Run test submission."], true),
  STOPPED_BY_USER: e("me", "stopped", "Info", "You stopped this test",
    "The test was stopped with the Stop button before it finished.",
    ["Press Run test to test it again."], true),

  // ---------------------------------------------------------------- readiness (set-up)
  HOST_NOT_ALLOWED: e("me", "setup", "Warning", "This website isn't on the allowed-sites list",
    "Real submits only happen on websites where \"Allow test submits\" is switched on (or that are listed in WBT_ALLOWED_SUBMIT_HOSTS). Every other website stays in safe mode, so no real lead is created.",
    ["Check with Poornima that this website's form goes to the Laravel quote builder with QA test mode installed.", "Run a normal test (safe mode) and check it looks right.", "Switch on \"Allow test submits\" on this website page."]),
  LIVE_SUBMIT_OFF: e("me", "setup", "Warning", "Live submits are switched off",
    "WBT_ALLOW_LIVE_SUBMIT isn't \"true\", so every test stops before sending the contact details.",
    ["Open tester/.env.local.", "Set WBT_ALLOW_LIVE_SUBMIT=true.", "Restart the tester."]),
  QA_SECRET_MISSING: e("me", "setup", "Warning", "The QA test secret isn't set",
    "The secret is what makes a submit count as a test in Laravel. Without it, the tester can't send a test submit.",
    ["Make a random value: node -e \"console.log(require('crypto').randomBytes(24).toString('hex'))\".", "Put it in WBT_QA_SECRET in tester/.env.local.", "Give the same value to Poornima for QA_TEST_SECRET in Laravel (privately).", "Restart the tester."]),
  QA_TOKEN_MISSING: e("me", "setup", "Warning", "The QA API address or token isn't set",
    "The tester needs the Laravel QA API's address and token to check that test mode is safe before every test submit.",
    ["Ask Poornima for the staging API address.", "Make a random token (same command as for the secret) and give it to Poornima for QA_API_TOKEN.", "Put both in WBT_QA_API_URL and WBT_QA_API_TOKEN in tester/.env.local.", "Restart the tester."]),
  QA_EMAIL_DOMAIN_MISSING: e("me", "setup", "Warning", "The QA test email domain isn't set",
    "Test submits use the email address qa+<secret>-<run>@<domain>. Without a domain, or with something that isn't a bare domain (for example a full email address), there is no test email address.",
    ["Use the domain only, like example.com: no name and no \"@\".", "Agree a domain with Poornima (one whose emails you receive).", "Put it in WBT_QA_EMAIL_DOMAIN in tester/.env.local and Poornima puts it in QA_TEST_EMAIL_DOMAIN.", "Restart the tester."]),
  QA_API_UNREACHABLE: e("poornima", "setup", "Warning", "The Laravel QA API can't be reached",
    "The tester asked Laravel's /api/qa/status and got no usable answer. The QA package may not be installed yet, or the address or token is wrong.",
    ["Poornima installs the QA package on staging (qa-test-mode/laravel/README.md).", "Check WBT_QA_API_URL and WBT_QA_API_TOKEN match Laravel's values.", "Press Check set-up."]),
  QA_LARAVEL_NOT_READY: e("poornima", "setup", "Warning", "QA test mode isn't fully set up in Laravel",
    "Laravel answers, but part of its QA set-up is missing (shown below), so a test email could go somewhere it shouldn't.",
    ["Poornima sets the missing QA_* values on staging (see qa-test-mode/laravel/README.md).", "Run the QA migration if the qa_messages table is missing.", "Press Check set-up."]),
  STRIPE_TEST_NOT_CONFIRMED: e("poornima", "setup", "Warning", "Stripe test mode isn't confirmed",
    "Laravel isn't using a Stripe test key on this server, so payments can't be tested safely.",
    ["Poornima switches staging to a Stripe test key (sk_test_ / pk_test_).", "Press Check set-up."]),
  OTP_POOL_EMPTY: e("me", "setup", "Warning", "No test phone numbers are available",
    "Test submits need a test phone number for the SMS code, and none is available (none set, or all paused).",
    ["Open the Funnel Test page and edit the test numbers, or set TWILIO_PHONE_NUMBERS in tester/.env.local.", "Unpause a number if they are all paused."]),
  EXPECTED_EVENTS_EMPTY: e("me", "setup", "Warning", "Expected tracking events aren't filled in",
    "The QA report can only say an event is missing once it knows which events this type of funnel should fire.",
    ["Ask whoever looks after tracking which events this funnel type fires.", "Fill them in in tester/src/qa/expectedEvents.ts (examples are in the file).", "Restart the tester."]),
  LIVE_BLOCKERS_NOT_CLEARED: e("poornima", "setup", "Warning", "Live server: the go-live blockers aren't done",
    "Laravel says it is a live server. Test submits there are only safe once test leads are hidden from clients, Zapier and reports.",
    ["Poornima finishes the three blockers (README-QA-TEST-MODE.md, section 6).", "Then set WBT_QA_LIVE_BLOCKERS_CLEARED=true in tester/.env.local."]),
  SITE_NOT_APPROVED: e("me", "setup", "Warning", "Live server: this website isn't approved",
    "On a live server each website needs your approval for a watched test submit.",
    ["Make sure someone can watch the run.", "Press \"Approve for live test\" in the QA panel."]),

  // ---------------------------------------------------------------- why a test stopped
  PRICE_MISMATCH: e("client", "website", "Critical", "Wrong price: the quote doesn't match the pricing rules",
    "The price the funnel showed is different from the price in this funnel's pricing rules.",
    ["Open Pricing & conditions and compare the expected and the shown price.", "If the site's prices changed on purpose, update the rules file in tester/pricing-rules/.", "Otherwise ask the site's developer to fix the price calculation."]),
  API_PRICE_MISMATCH: e("client", "website", "Critical", "Price on the page is different from the API",
    "The funnel's API (the prices set in the Laravel dashboard) sent one price for a product, and the page showed another, or showed the product with no matching price.",
    ["Open Pricing & conditions and compare the API price and the page price for that product.", "Check the product's price in the Laravel dashboard for this client.", "If the dashboard is right, ask the site's developer why the page shows a different price (VAT, discount, an old cached price)."]),
  FORM_VALIDATION_MISSING: e("client", "website", "Warning", "The form accepts empty or wrong contact details",
    "With the contact fields left empty, or with a wrong email or phone number, the form moved on or tried to send, or gave no message saying what was wrong.",
    ["Open the quote form, leave the email empty and press the forward button.", "The form should show a clear message next to the field and not move on.", "Ask the site's developer to add the missing checks."]),
  FORM_BACK_LOSES_DATA: e("client", "website", "Warning", "Back loses the visitor's answers",
    "After pressing Back, the answer given on the step before was no longer selected, so the visitor has to answer again.",
    ["Open the quote form, answer two questions and press Back.", "The earlier answer should still be selected.", "Ask the site's developer to keep the answers when going back."]),
  FORM_DOUBLE_SUBMIT: e("client", "website", "Critical", "The form was sent more than once",
    "The request that sends the quote went out more than once in one test, which can create duplicate leads and emails.",
    ["Check the Laravel dashboard for two leads from the same test.", "Ask the site's developer to disable the final button after the first click."]),
  PAGE_NOT_CHECKED: e("me", "setup", "Info", "Some pages of the website were not checked",
    "The whole-website check opens a limited number of pages, and never opens files, admin, login or checkout pages. Those are listed with the reason.",
    ["See Pages checked in the Full QA report for the list and the reasons.", "To check more pages, raise the page limit and run the website check again."]),
  PRICE_SUSPICIOUS: e("client", "website", "Info", "Price looks odd",
    "A plain check (no pricing rules) found an odd price: £0, a broken price, a total that doesn't add up, or a price that went down after adding an option.",
    ["Check the price on the site yourself with the same answers.", "If it's wrong, ask the site's developer to fix it.", "To check prices properly, add a pricing rules file for this funnel."]),
  TEST_TIMED_OUT: e("me", "unclear", "Warning", "Timed out: the test took too long",
    "The test was still running after its time limit, so it was stopped.",
    [RUN_AGAIN, OPEN_STEPS, "If it times out again at the same place, check the site answers quickly there."]),
  STEP_TIMEOUT: e("client", "website", "Warning", "A page or the site's server answered too slowly",
    "A step waited too long for the page or the site's server, so the test couldn't go on.",
    [OPEN_STEPS, "Check the failing request under \"API calls\" and the server's response time.", RUN_AGAIN]),
  OTP_LIMIT: e("me", "setup", "Warning", "The test phone numbers reached their SMS limit",
    "The SMS code service refused to text the test numbers for now. The website's form isn't at fault.",
    ["Wait about 10 minutes.", RUN_AGAIN, "If it keeps happening, add another test number on the Funnel Test page."]),
  OTP_FAILED: e("client", "website", "Critical", "The SMS code never arrived",
    "The funnel asked for an SMS code, but no code reached the test number in time.",
    ["Check the site's SMS provider is working and isn't blocking repeated requests.", "Check the Twilio logs for the test number (by its label).", RUN_AGAIN]),
  OTP_TWILIO_BLOCKED: e("me", "setup", "Warning", "Twilio blocked the SMS code",
    "The site sent the code, but Twilio filtered it out (error 30038) before it reached the tester.",
    ["Ask Twilio Support to lift the content filter on the test numbers.", "Nothing to change on the website."]),
  OTP_NOT_CONFIGURED: e("me", "setup", "Warning", "The tester can't receive SMS codes",
    "This funnel asks for an SMS code, but Twilio isn't set up in the tester.",
    ["Add the Twilio account details and test numbers to tester/.env.local.", "Restart the tester."]),
  FIREWALL_BLOCKED: e("client", "setup", "Warning", "The website's firewall blocked the tester",
    "The site's firewall or bot check showed its \"are you human?\" page, so the form wasn't reached.",
    ["Ask whoever manages the site's hosting to whitelist this computer's internet address.", "Or wait: temporary blocks lift by themselves (the tester stays away for 30 minutes).", RUN_AGAIN]),
  NO_PRODUCT: e("client", "website", "Critical", "The site has no product for these answers",
    "The quote went through, but the results said there's no product for the answers given. A visitor with the same answers reaches a dead end.",
    [OPEN_STEPS, "Check the site's product list covers these answers, or that the results page offers a next step."]),
  SITE_ERROR_MESSAGE: e("client", "website", "Critical", "The website showed an error message",
    "The website showed its own error message and then didn't load the next page.",
    ["Try the form yourself with the same answers.", "If you see the same message, send it and the time to the site's developer."]),
  SITE_SCRIPT_CRASH: e("client", "website", "Critical", "The form's own code crashes",
    "The website's JavaScript threw an error and the page stopped moving on. Real visitors get stuck here too.",
    ["Send the error (in \"What the tester saw\") to the site's developer: it names the broken file and line."]),
  PAGE_NOT_FOUND: e("client", "website", "Critical", "The quote page doesn't exist (page not found)",
    "The funnel's address shows a \"page not found\" error instead of the quote form.",
    ["Restore the quote page, or point the site's quote buttons at the right page.", "If the funnel moved for good, delete it here and press Find funnels."]),
  SSL_PROBLEM: e("client", "website", "Critical", "The site's SSL certificate has a problem",
    "Browsers show a \"connection is not private\" warning instead of the website, so most visitors never reach the form.",
    ["Renew the SSL certificate in the site's hosting.", RUN_AGAIN]),
  SITE_UNREACHABLE: e("client", "website", "Critical", "The website can't be reached",
    "The browser couldn't connect to the website at all.",
    ["Check the domain and hosting are working (Check page).", RUN_AGAIN]),
  SITE_TOO_SLOW: e("client", "website", "Warning", "The website is too slow to load",
    "The homepage didn't finish loading within 60 seconds, even on a second try.",
    ["Check the site's hosting and caching.", RUN_AGAIN]),
  ADDRESS_LOOKUP_REJECTED: e("client", "website", "Critical", "The site's address lookup rejects every search",
    "The site's own server refuses postcode searches (usually a cached page holding an expired security code), so nobody can get past the postcode step.",
    ["In the site's WordPress: LiteSpeed Cache → Toolbox → Purge All.", "Exclude the quote page from page caching so it doesn't come back."]),
  SITE_DATABASE_ERROR: e("client", "website", "Critical", "The quote form crashes when saving",
    "The site's save step failed with a database error (for example on an address with an apostrophe). Real customers hit it too, and it's a security hole.",
    ["Ask the site's developer to use parameterised queries ($wpdb->insert / $wpdb->prepare) in the form's save code."]),
  SITE_SERVER_ERROR: e("client", "website", "Critical", "The website's server returned an error",
    "A request the form depends on failed on the site's own server.",
    ["Pass the request shown to the site's developer.", "The full list of requests is under \"API calls\" in the step-by-step report."]),
  PAGE_LOAD_FAILED: e("client", "website", "Warning", "A page couldn't be opened",
    "The browser couldn't load a page (network error, or the site didn't respond).",
    ["Check the site is up (Check page).", RUN_AGAIN]),
  PAGE_DOWN: e("client", "website", "Critical", "The page is down",
    "The funnel page didn't load when the test started.",
    ["Fix or restore the page.", RUN_AGAIN]),
  LEFT_SITE: e("client", "website", "Warning", "The funnel sends visitors to a different website",
    "Part-way through, the funnel moved to another domain. The tester stops there for safety.",
    ["If that's intended (for example an outside booking system), this funnel can't be tested end to end.", "Otherwise fix the link on the site."]),
  ADDRESS_NOT_FOUND: e("client", "website", "Critical", "No addresses came up for the postcode",
    "The tester searched two valid postcodes, but the address list never appeared.",
    ["Try a postcode search on the site yourself.", "If no addresses appear, check the site's address lookup (API key or cache)."]),
  FORM_SENT_STUCK: e("client", "website", "Critical", "The form was sent, but the page never moved on",
    "The site took the details, but never went on to the next page (often the SMS step refused the number).",
    ["Check the site's SMS / verification service for that time.", RUN_AGAIN]),
  BUTTON_NO_RESPONSE: e("client", "website", "Critical", "The button didn't respond",
    "The details were filled in and the button was clicked, but the page didn't move on.",
    [OPEN_STEPS, "Look for an error message on the screenshot, and for a failing request under \"API calls\"."]),
  STEP_STUCK: e("me", "unclear", "Warning", "The test got stuck on one step",
    "The tester couldn't get past this step and gave up. It could be the site or the tester.",
    [OPEN_STEPS, "Try the same step on the site yourself.", "If it works for you, run the test again; if not, the site needs fixing."]),
  ELEMENT_NOT_FOUND: e("tester", "tester", "Warning", "The tester couldn't find a field or button",
    "The fields or buttons the tester tried to use weren't on the page (the page changed, or they're hidden).",
    [RUN_AGAIN, "If it fails at the same step every time, check that step: the form may be broken there."]),
  OVERLAY_BLOCKED: e("client", "website", "Warning", "A pop-up covered the button",
    "A pop-up, cookie banner or overlay covered the button the test needed.",
    ["Check the pop-up closes properly on this device.", "Make sure it doesn't cover the form."]),
  BLANK_PAGE: e("client", "website", "Critical", "The results page stayed blank",
    "The results page opened, but its products and prices never loaded (the tester waited and reloaded once).",
    ["Open the results page yourself after a quote.", "If it's empty, ask the site's developer to check the results page's requests."]),
  MAX_STEPS: e("tester", "tester", "Warning", "The test ran out of steps",
    "The tester used all its steps without reaching a thank-you or results page, usually going round in circles.",
    ["Open \"Step by step\" and look where it repeated itself.", "If a step really can't go on, the site needs fixing; otherwise report it as a tester bug."]),
  AI_REPLY_CUT: e("tester", "tester", "Info", "The AI's reply was cut off",
    "The AI's answer was too long and got cut off. Nothing to do with the website.",
    [RUN_AGAIN]),
  AI_COULD_NOT_DECIDE: e("me", "setup", "Warning", "The AI couldn't decide what to do",
    "The call to the AI failed, often because of the OpenAI key, its quota or an outage.",
    ["Check OPENAI_API_KEY and its usage limits.", RUN_AGAIN]),
  TESTER_RESTARTED: e("tester", "tester", "Info", "The tester restarted during the test",
    "The tester program restarted while this test was running, so its progress was lost.",
    [RUN_AGAIN]),
  BROWSER_CLOSED: e("me", "tester", "Info", "The test's browser window was closed",
    "The Chrome window the tester was using was closed (or crashed) during the test.",
    ["Run it again and leave the Chrome windows alone until the test finishes.", "To hide them, set WBT_HEADLESS=true in tester/.env.local."]),
  TESTER_CRASHED: e("tester", "tester", "Warning", "The tester crashed during the test",
    "Something went wrong inside the tester, not on the website.",
    [RUN_AGAIN, "If it keeps happening on this site, send the report to whoever maintains the tester."]),
  UI_CHECK_UNFINISHED: e("tester", "tester", "Info", "The design check didn't finish",
    "The landing page check stopped before it was done.",
    ["Run the check again."]),
  UNKNOWN_FAILURE: e("tester", "unclear", "Warning", "The test didn't finish",
    "The test stopped for a reason the tester doesn't recognise yet.",
    [OPEN_STEPS, "Report it as a tester bug so it can get its own explanation."]),

  // ---------------------------------------------------------------- the QA report
  LEAK_DETECTED: e("client", "website", "Critical", "Contact details sent outside the checked API",
    "The page tried to send the test contact details somewhere QA test mode doesn't cover. The tester stopped it.",
    ["Find out what that host does with the details.", "Only if it can't create a real lead or message, add it to WBT_QA_EXTRA_HOSTS."]),
  STRIPE_SECRET_EXPOSED: e("client", "website", "Critical", "Stripe live secret key exposed in the browser",
    "A Stripe live SECRET key reached the browser, where anyone visiting the site can read it and use the Stripe account.",
    ["Roll (replace) the key in the Stripe dashboard now.", "Ask the developer to keep the secret key on the server only: the browser should only get the publishable key (pk_live_).", "The key itself is never shown in reports."]),
  HTTP_SERVER_ERROR: e("client", "website", "Warning", "A request failed on the site's server (5xx)",
    "The site's server answered a request with an error.",
    ["Check the site's server log for the address shown."]),
  HTTP_CLIENT_ERROR: e("client", "website", "Info", "A request was refused or not found (4xx)",
    "The site answered a request with \"refused\" or \"not found\".",
    ["Check the address exists and the request is allowed."]),
  FORM_BROKEN_IMAGE: e("client", "website", "Warning", "Image not loading in the quote form",
    "A picture on this step of the quote form doesn't load, so the visitor sees a blank box or a broken-image icon.",
    ["Open the image address shown: if it doesn't open, upload the image again or fix its address.", "Ask the site's developer to check the step named."]),
  FORM_BROKEN_LINK: e("client", "website", "Warning", "Broken link in the quote form",
    "A link on this step of the quote form goes to a page that doesn't exist or has an error, so a visitor who clicks it gets stuck.",
    ["Open the link shown: fix its address or remove it.", "Ask the site's developer to check the step named."]),
  JS_ERROR: e("client", "website", "Warning", "JavaScript error on the page",
    "The site's own script crashed on this page.",
    ["Send the error shown to the site's developer (it names the file and line)."]),
  STOPPED_REQUEST_NOTICED: e("me", "tester", "Info", "The page noticed a request the tester stopped",
    "Most likely a request the tester stops on purpose in tests (tracking, CRM, payment). Not a site problem.",
    ["Nothing to do."]),
  CONSOLE_ERROR: e("client", "website", "Info", "Console error",
    "The browser console showed an error on this page.",
    ["Check the error shown; often harmless, but it can point to a broken script."]),
  EMAIL_OWNER_MISSING: e("poornima", "setup", "Critical", "No email to the website owner",
    "Laravel didn't create the owner's email for this lead, so the client would not hear about it.",
    ["Poornima checks this client's mail settings and the Laravel log for the test run."]),
  EMAIL_ADMIN_CC_MISSING: e("poornima", "setup", "Warning", "No admin copy (Cc) on the owner email",
    "The owner email had no admin copy. That's fine only if this client has no admin/Cc address set.",
    ["Poornima checks whether this client should have an admin Cc."]),
  EMAIL_CUSTOMER_MISSING: e("poornima", "setup", "Warning", "No confirmation email to the customer",
    "Laravel didn't create the customer's confirmation email.",
    ["Poornima checks the customer email settings for this client and the Laravel log."]),
  EMAIL_NO_TEST_NAME: e("poornima", "setup", "Warning", "An email doesn't contain the customer's name",
    "The test name (\"WBT Support\") is missing from this email, so its template may not fill in the customer's details.",
    ["Poornima checks the email template for this client."]),
  EMAIL_NO_PRICE: e("poornima", "setup", "Info", "The owner email shows no price",
    "No £ amount was found in the owner email. Fine if this funnel has no price.",
    ["If this funnel has a price, Poornima checks the email template."]),
  EMAIL_BAD_LINKS: e("poornima", "setup", "Warning", "An email has broken-looking links",
    "Some links in the email are empty or look like placeholders.",
    ["Poornima checks the links in the email template."]),
  EMAIL_LEAK: e("poornima", "setup", "Critical", "A test email went outside the QA inbox",
    "A test email was blocked or went somewhere other than the QA inbox.",
    ["Poornima checks the QA mailer and inbox settings (QA_MAIL_*, QA_TEST_INBOX).", "Don't run more test submits until this is fixed."]),
  EMAILS_NOT_CHECKED: e("poornima", "setup", "Warning", "The emails couldn't be checked",
    "The QA API couldn't be read after the submit, so the captured emails weren't checked.",
    ["Check WBT_QA_API_URL and WBT_QA_API_TOKEN.", "Poornima checks the Laravel server is up."]),
  TRACKING_EVENT_MISSING: e("client", "website", "Warning", "An expected tracking event never fired",
    "This funnel type should fire this event, but it wasn't seen during the test.",
    ["Check the GTM container and the funnel's dataLayer push.", "If the event isn't needed for this funnel, remove it from tester/src/qa/expectedEvents.ts."]),

  // ---------------------------------------------------------------- results page and tracking
  RESULTS_BUTTON_FAILED: e("client", "website", "Warning", "A results-page button doesn't work",
    "A button on the thank-you / results page (for example Save quote or Checkout) didn't do what it should.",
    [OPEN_STEPS, "Try the button yourself and send what happens to the site's developer."]),
  STRIPE_TEST_KEY_ON_LIVE: e("client", "website", "Warning", "Stripe uses a TEST key on the live site",
    "Checkout runs on a Stripe test key, so real customers can't pay.",
    ["Ask the site's developer to put the live Stripe key back."]),
  GTM_MISSING: e("client", "website", "Warning", "Google Tag Manager not found on the quote form",
    "The quote form doesn't load Google Tag Manager, so leads from it aren't tracked.",
    ["Add the site's GTM container to the quote form page."]),

  // ---------------------------------------------------------------- design checks (notes, never fail a test)
  DESIGN_OVERFLOW: e("client", "website", "Info", "Page is wider than the screen",
    "Part of the page sticks out past the screen edge, so visitors have to scroll sideways.",
    ["Ask the site's developer to make the element shown fit the screen."]),
  DESIGN_SMALL_TAP: e("client", "website", "Info", "Tap target too small",
    "On mobile, buttons or links smaller than 44 px are hard to tap.",
    ["Ask the site's developer to make the items shown at least 44 px tall and wide."]),
  DESIGN_SMALL_TEXT: e("client", "website", "Info", "Text too small",
    "On mobile, text under 14 px is hard to read.",
    ["Ask the site's developer to make the text shown at least 14 px."]),
  DESIGN_CLIPPED_TEXT: e("client", "website", "Info", "Text cut off",
    "Some text doesn't fit its box and is cut off.",
    ["Ask the site's developer to let the box grow or wrap the text."]),
  DESIGN_OVERLAP: e("client", "website", "Info", "Text overlapping",
    "Two pieces of text sit on top of each other.",
    ["Ask the site's developer to fix the layout of the items shown."]),
  DESIGN_BROKEN_IMAGE: e("client", "website", "Info", "Broken image",
    "An image on the page doesn't load.",
    ["Replace or remove the image shown."]),
  DESIGN_CONSOLE_ERROR: e("client", "website", "Info", "Console error on the page",
    "The page's own script reported an error in the browser console.",
    ["Send the error to the site's developer."]),
  DESIGN_BROKEN_LINK: e("client", "website", "Info", "Broken link",
    "A link to one of the site's own pages leads to an error page.",
    ["Fix or remove the link shown."]),
  DESIGN_AI_NOTE: e("client", "website", "Info", "Design note from the AI review",
    "The AI looked at a screenshot and noted something that may look wrong to visitors. Notes only, never a fail.",
    ["Look at the screenshot.", "If you agree, send the note to the site's developer."]),
  DESIGN_PAGE_FAILED: e("client", "website", "Info", "The page didn't open for the design check",
    "The design check couldn't open this page.",
    ["Open the page yourself; if it's broken, fix or remove it."]),
} satisfies Record<string, CatalogEntry>;

export type IssueCode = keyof typeof ISSUE_CATALOG;

export const isIssueCode = (code: unknown): code is IssueCode => typeof code === "string" && Object.prototype.hasOwnProperty.call(ISSUE_CATALOG, code);

/** The catalog entry for a code; an unknown code gets the "didn't finish" entry (and a test fails on it). */
export function catalogEntry(code: string): CatalogEntry & { code: IssueCode } {
  const c: IssueCode = isIssueCode(code) ? code : "UNKNOWN_FAILURE";
  return { code: c, ...ISSUE_CATALOG[c] };
}

// ---------------------------------------------------------------------------
// Why a test stopped: the walker's failure text -> a code, what the tester saw, and a
// short stable "subject" for the known-issue memory (so a new run with the same problem
// matches, but a different problem doesn't).
// ---------------------------------------------------------------------------
export interface ClassifiedFailure {
  code: IssueCode;
  /** What the tester saw, in plain words (shown as "What the tester saw") */
  detail: string;
  /** The stable part of the detail, for issueFingerprint */
  subject: string;
}

const SAFE_STOP = /^Stopped by safe mode/i;
const stepOf = (f: string) => f.match(/step (\d+)/)?.[1] ?? "";

export function classifyFailure(failure: string | null | undefined, siteProblem?: string | null): ClassifiedFailure | null {
  const f = failure ?? "";
  const site = siteProblem ?? "";
  if (!f && !site) return null;
  const out = (code: IssueCode, detail: string, subject = ""): ClassifiedFailure => ({ code, detail: detail.trim(), subject });

  if (SAFE_STOP.test(f)) return out("SAFE_MODE_STOPPED", "The quote form worked up to its contact details. They were filled in but not sent.");
  if (/^Pricing:/i.test(f)) {
    const d = f.replace(/^Pricing:\s*/i, "");
    return out("PRICE_MISMATCH", d, d);
  }
  if (/^Timed out/i.test(f)) return out("TEST_TIMED_OUT", f.replace(/^Timed out:\s*/i, ""), stepOf(f));
  if (/^OTP limit/i.test(f)) return out("OTP_LIMIT", f);
  if (/^Blocked by the site's firewall/.test(f)) return out("FIREWALL_BLOCKED", f.replace(/^Blocked by the site's firewall:\s*/, ""));

  const noProduct = f.match(/No product for these answers: .*?said "(.+?)"/);
  if (noProduct) return out("NO_PRODUCT", `The site's results said "${noProduct[1]}".`, noProduct[1]);

  const siteMessage = f.match(/\| Site message: "(.+)"$/)?.[1];
  if (siteMessage && /Every action failed|Action execution failed|could not be found|loading screen|never finished loading|stuck|ran out of steps/i.test(f)) {
    const step = stepOf(f);
    return out("SITE_ERROR_MESSAGE", `${step ? `At step ${step} the` : "The"} website showed "${siteMessage}" and didn't go on.${site ? ` ${site}` : ""}`, siteMessage);
  }
  const codeError = f.match(/\| Site code error: (.+)$/)?.[1];
  if (codeError && !site) return out("SITE_SCRIPT_CRASH", `The website's JavaScript said: "${codeError}"`, codeError);
  if (/^Funnel page not found/i.test(f)) {
    const url = f.match(/https?:\/\/\S+/)?.[0] ?? "";
    return out("PAGE_NOT_FOUND", `${url || "The funnel page"} shows "page not found".`, url);
  }
  if (/^Site security certificate problem|net::ERR_CERT_/i.test(f)) return out("SSL_PROBLEM", /expired|ERR_CERT_DATE_INVALID/.test(f) ? "The certificate has expired." : "The certificate is invalid.");
  if (/^Site not reachable/i.test(f)) return out("SITE_UNREACHABLE", f.replace(/^Site not reachable:\s*/, ""));
  if (/^Site too slow/i.test(f)) return out("SITE_TOO_SLOW", "The homepage didn't finish loading within 60 seconds, even on a second try.");

  if (/session has expired|security token is out of date/i.test(site)) return out("ADDRESS_LOOKUP_REJECTED", site);
  if (/SQL syntax|SQLSTATE|mysql/i.test(site)) return out("SITE_DATABASE_ERROR", site);
  if (site) return out("SITE_SERVER_ERROR", site, site.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z?/g, ""));

  if (/^Stopped by user/i.test(f)) return out("STOPPED_BY_USER", "The test was stopped with the Stop button.");
  if (/interrupted \(the funnel tester restarted\)/i.test(f)) return out("TESTER_RESTARTED", "The tester restarted while this test was running.");
  if (/browser has been closed|Target page, context or browser/i.test(f)) return out("BROWSER_CLOSED", "The test's Chrome window was closed or crashed.");
  if (/net::ERR_|ERR_ABORTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION/i.test(f)) return out("PAGE_LOAD_FAILED", f.split("\n")[0], f.match(/net::ERR_[A-Z_]+/)?.[0] ?? "");
  if (/^Skipped: page is down/i.test(f)) return out("PAGE_DOWN", f.replace(/^Skipped: page is down \(?/, "The page didn't load: ").replace(/\)$/, ""));
  if (/Check crashed|Check did not finish/i.test(f)) return out("UI_CHECK_UNFINISHED", f.split("\n")[0]);
  if (/Walk crashed|Test crashed/i.test(f)) return out("TESTER_CRASHED", f.replace(/^(Walk|Check) crashed:\s*(Error:\s*)?/, "").split("\n")[0]);

  if (/Navigated off the original site/i.test(f)) {
    const to = f.match(/to (https?:\/\/[^\s)]+)/)?.[1] ?? "";
    let host = "";
    try {
      host = to ? new URL(to).hostname : "";
    } catch {
      host = "";
    }
    return out("LEFT_SITE", `The funnel moved to another website${to ? ` (${to})` : ""}.`, host);
  }
  if (/OTP blocked .*Twilio/i.test(f)) return out("OTP_TWILIO_BLOCKED", "Twilio filtered out the code (error 30038).");
  if (/OTP required .*no code arrived|OTP code .* received but|Failed to submit OTP/i.test(f)) {
    if (/Twilio is not configured/i.test(f)) return out("OTP_NOT_CONFIGURED", "Twilio isn't set up in the tester.");
    const detail = f.match(/no code arrived: (.+)$/)?.[1];
    return out("OTP_FAILED", detail ? `${detail.charAt(0).toUpperCase()}${detail.slice(1)}` : "No SMS code reached the test number in time.");
  }
  if (/AI planning failed.*(SyntaxError|JSON)/i.test(f)) return out("AI_REPLY_CUT", "The AI's reply was cut off.");
  if (/AI planning failed/i.test(f)) return out("AI_COULD_NOT_DECIDE", "The call to the AI failed.");
  if (/Exceeded max steps/i.test(f)) return out("MAX_STEPS", `The tester used all ${f.match(/Exceeded max steps \((\d+)\)/)?.[1] ?? "its"} steps.`);
  if (/Every action failed|could not be found on the page/i.test(f)) {
    const step = stepOf(f);
    return out("ELEMENT_NOT_FOUND", `${step ? `At step ${step} the` : "The"} fields or buttons weren't on the page.`, step);
  }
  if (/results page opened but stayed blank/i.test(f)) return out("BLANK_PAGE", f);
  if (
    /^Blocked/i.test(f) &&
    /populated address|failed to produce .{0,40}address|address (dropdown|list) (never|didn'?t|did not|wasn'?t|was not)|no address(es)? (came up|appeared|were found|found|in the list)|address (lookup|search) (failed|returned nothing|is broken)|postcode (search|lookup) (failed|returned nothing|didn'?t)/i.test(f) &&
    !/checkout|payment|stripe|installation date|card details/i.test(f)
  ) {
    return out("ADDRESS_NOT_FOUND", "Two test postcodes were searched; no address list appeared.");
  }
  if (/^Sent but stuck at step/i.test(f)) {
    const step = stepOf(f);
    const answer = f.match(/the site answered \((.+?)\), but/)?.[1];
    return out("FORM_SENT_STUCK", `${step ? `At step ${step} the` : "The"} details were sent${answer ? ` (the site answered ${answer})` : ""}, but the page never moved on.`, step);
  }
  if (/checkbox|terms|submi(t|ssion)/i.test(f) && /^Blocked/i.test(f)) {
    const step = stepOf(f);
    return out("BUTTON_NO_RESPONSE", `${step ? `At step ${step} the` : "The"} details were filled in and the button was clicked, but the page didn't move on.`, step);
  }
  if (/^Blocked at step/i.test(f)) {
    const step = stepOf(f);
    return out("STEP_STUCK", `The tester couldn't get past step ${step || "?"}. It said: "${f.replace(/^Blocked at step \d+:\s*/, "").slice(0, 300)}"`, step);
  }
  return out("UNKNOWN_FAILURE", f.slice(0, 400));
}

/** The walker's failure reasons (diagnostics.ts) -> a code, when the failure text alone says less. */
export const REASON_CODE: Record<string, IssueCode> = {
  OTP_LIMIT: "OTP_LIMIT",
  OVERLAY_BLOCKED: "OVERLAY_BLOCKED",
  "ELEMENT_NOT_FOUND/HIDDEN": "ELEMENT_NOT_FOUND",
  TIMEOUT: "STEP_TIMEOUT",
  BOT_BLOCK: "FIREWALL_BLOCKED",
  NAVIGATION_ERROR: "PAGE_LOAD_FAILED",
};

/** Whole-website design check finding kinds (siteCheck.ts) -> code */
export const DESIGN_CODE: Record<string, IssueCode> = {
  overflow: "DESIGN_OVERFLOW",
  "small-tap": "DESIGN_SMALL_TAP",
  "small-text": "DESIGN_SMALL_TEXT",
  "clipped-text": "DESIGN_CLIPPED_TEXT",
  overlap: "DESIGN_OVERLAP",
  "broken-image": "DESIGN_BROKEN_IMAGE",
  "console-error": "DESIGN_CONSOLE_ERROR",
  "broken-link": "DESIGN_BROKEN_LINK",
  ai: "DESIGN_AI_NOTE",
  "page-failed": "DESIGN_PAGE_FAILED",
};

// ---------------------------------------------------------------------------
// Known-issue memory: a short fingerprint of an issue's stable details. A known issue
// only stays quiet while its fingerprint is the same; new details make it active again.
// ---------------------------------------------------------------------------
export function normalizeIssueSubject(s: string): string {
  return s
    .toLowerCase()
    .replace(/\d{4}-\d\d-\d\d[t ][\d:.]+z?/g, "") // timestamps
    .replace(/\b\d+(\.\d+)?\s*(ms|s|sec|seconds?|minutes?)\b/g, "") // durations
    .replace(/qa\+[^@\s]*@\S+/g, "qa+@") // test email addresses (and their run ids)
    .replace(/[?#][^\s"')]*/g, "") // query strings
    .replace(/\b[0-9a-f]{12,}\b/g, "#") // long ids
    .replace(/\s+/g, " ")
    .trim();
}

/** FNV-1a, 32 bits, as 8 hex characters: short and the same in the browser and in Node. */
export function issueFingerprint(code: string, subject: string): string {
  const text = `${code}|${normalizeIssueSubject(subject)}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}
