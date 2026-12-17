/**
 * The issue catalog (src/issueCatalog.ts): every issue must explain itself.
 *
 *   npx tsx test/issueCatalog.test.ts
 *
 * Fails when:
 *  - a catalog entry is missing its title, "why", steps, "who" or severity;
 *  - any code used in the tester or the dashboard has no catalog entry (the source code
 *    is scanned, so a new issue can't be added without its explanation);
 *  - a design finding kind or a walker failure reason has no code;
 *  - a known failure text isn't recognised, or the known-issue fingerprint is unstable.
 */
import fs from "node:fs";
import path from "node:path";
import {
  catalogEntry,
  classifyFailure,
  DESIGN_CODE,
  ISSUE_CATALOG,
  issueFingerprint,
  isIssueCode,
  REASON_CODE,
  WHO_LABEL,
} from "../src/issueCatalog";

const say = (...args: unknown[]) => process.stdout.write(args.join(" ") + "\n");
let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`);
}

const TESTER = path.join(__dirname, "..");
const APP = path.join(TESTER, "..");

say("\n## Every entry is complete");
const incomplete: string[] = [];
for (const [code, c] of Object.entries(ISSUE_CATALOG)) {
  if (!/^[A-Z][A-Z0-9_]+$/.test(code)) incomplete.push(`${code}: code must be UPPER_SNAKE_CASE`);
  if (!c.title?.trim()) incomplete.push(`${code}: no title`);
  if (!c.why?.trim()) incomplete.push(`${code}: no "why"`);
  if (!Array.isArray(c.steps) || c.steps.length === 0 || c.steps.some((s) => !s.trim())) incomplete.push(`${code}: no steps`);
  if (!(c.who in WHO_LABEL)) incomplete.push(`${code}: unknown "who"`);
  if (!["Critical", "Warning", "Info"].includes(c.severity)) incomplete.push(`${code}: unknown severity`);
  // Nothing secret in the explanations
  if (/sk_live_[0-9A-Za-z]{4}|\+44\d{6}|whsec_/i.test(JSON.stringify(c))) incomplete.push(`${code}: looks like it contains a secret or a number`);
}
check(`${Object.keys(ISSUE_CATALOG).length} entries, all complete`, incomplete.length === 0, incomplete.join("; "));
check("the codes the brief named all exist", [
  "SAFE_MODE_STOPPED", "HOST_NOT_ALLOWED", "LIVE_SUBMIT_OFF", "QA_SECRET_MISSING", "QA_API_UNREACHABLE", "BUTTON_NO_RESPONSE",
  "STEP_TIMEOUT", "BLANK_PAGE", "AI_COULD_NOT_DECIDE", "OTP_FAILED", "PRICE_MISMATCH", "LEAK_DETECTED",
].every(isIssueCode));
check("safe mode is a state, not an issue", ISSUE_CATALOG.SAFE_MODE_STOPPED.notAnIssue === true && ISSUE_CATALOG.SAFE_MODE_STOPPED.title === "Stopped before submit (safe mode)");
check("an unknown code still gets an explanation", catalogEntry("NO_SUCH_CODE").code === "UNKNOWN_FAILURE");

say("\n## Every code used in the code has a catalog entry");
function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of fs.readdirSync(dir)) {
    if (["node_modules", ".next", "test", "reports", "screenshots", "data", "dist"].includes(name)) continue;
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts") && name !== "issueCatalog.ts") out.push(full);
  }
  return out;
}
const testerFiles = sourceFiles(path.join(TESTER, "src"));
const appFiles = ["app", "components", "utils"].flatMap((d) => (fs.existsSync(path.join(APP, d)) ? sourceFiles(path.join(APP, d)) : []));
const files = [...testerFiles, ...appFiles];
// Ways a code is written. In the tester: code: "X", issue("X", ...), catalogEntry("X").
// In the dashboard (where "code" is also used for error codes such as TESTER_OFFLINE):
// issueCode: "X", or one of the helper calls.
const CALLS = String.raw`\b(?:issue|catalogEntry|explainIssue|readyItem)\(\s*"([A-Z][A-Z0-9_]{2,})"`;
const TESTER_USE = new RegExp(String.raw`\b(?:code|issueCode)\s*[:=]\s*"([A-Z][A-Z0-9_]{2,})"|` + CALLS, "g");
const APP_USE = new RegExp(String.raw`\bissueCode\s*[:=]\s*"([A-Z][A-Z0-9_]{2,})"|` + CALLS, "g");
const missing = new Set<string>();
let uses = 0;
for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  for (const m of text.matchAll(testerFiles.includes(file) ? TESTER_USE : APP_USE)) {
    const code = m[1] ?? m[2];
    uses++;
    if (!isIssueCode(code)) missing.add(`${code} (${path.relative(APP, file)})`);
  }
}
check(`${uses} uses in ${files.length} files, none missing from the catalog`, missing.size === 0, [...missing].join(", "));
check("the scan really sees the tester's issues", uses >= 15, `${uses} found`);

say("\n## Design kinds and failure reasons all have a code");
const siteCheckSrc = fs.readFileSync(path.join(TESTER, "src", "siteCheck.ts"), "utf8");
const kinds = [...(siteCheckSrc.match(/export type ProblemKind =([\s\S]*?);/)?.[1] ?? "").matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
check(`design kinds (${kinds.join(", ")})`, kinds.length > 5 && kinds.every((k) => isIssueCode(DESIGN_CODE[k])), kinds.filter((k) => !isIssueCode(DESIGN_CODE[k])).join(", "));
const diagSrc = fs.readFileSync(path.join(TESTER, "src", "diagnostics.ts"), "utf8");
const reasons = [...(diagSrc.match(/export type FailureReason =([\s\S]*?);/)?.[1] ?? "").matchAll(/"([A-Z_/]+)"/g)].map((m) => m[1]).filter((r) => r !== "OTHER");
check(`walker failure reasons (${reasons.join(", ")})`, reasons.length > 3 && reasons.every((r) => isIssueCode(REASON_CODE[r])));
check("every code in the code maps is a catalog code", [...Object.values(DESIGN_CODE), ...Object.values(REASON_CODE)].every(isIssueCode));

say("\n## Failure texts are recognised");
const corpus: [string, string, string?][] = [
  ["Stopped by safe mode at step 3: the quote form works up to its contact details", "SAFE_MODE_STOPPED"],
  ["Pricing: Gas + filter: Expected £2,250, got £2,500", "PRICE_MISMATCH"],
  ['Timed out: the test was still on "Testing..." after 60 minutes (during step 4), so it was stopped.', "TEST_TIMED_OUT"],
  ["OTP limit reached on every test number", "OTP_LIMIT"],
  ["Blocked by the site's firewall: it showed a human check to this computer's internet address (1.2.3.4).", "FIREWALL_BLOCKED"],
  ['Blocked at step 6: No product for these answers: the site said "product not found"', "NO_PRODUCT"],
  ['Blocked at step 4: Every action failed | Site message: "Something went wrong"', "SITE_ERROR_MESSAGE"],
  ["Blocked at step 2: stuck | Site code error: TypeError: x is undefined at app.js:10", "SITE_SCRIPT_CRASH"],
  ["Funnel page not found: https://example.test/quote/ shows a 404", "PAGE_NOT_FOUND"],
  ["Site security certificate problem: net::ERR_CERT_DATE_INVALID", "SSL_PROBLEM"],
  ["Site not reachable: DNS lookup failed", "SITE_UNREACHABLE"],
  ["Site too slow: homepage didn't load in 60s", "SITE_TOO_SLOW"],
  ["Stopped by user", "STOPPED_BY_USER"],
  ["Test interrupted (the funnel tester restarted)", "TESTER_RESTARTED"],
  ["Target page, context or browser has been closed", "BROWSER_CLOSED"],
  ["page.goto: net::ERR_CONNECTION_RESET at https://example.test", "PAGE_LOAD_FAILED"],
  ["Skipped: page is down (503)", "PAGE_DOWN"],
  ["Walk crashed: Error: boom", "TESTER_CRASHED"],
  ["Check did not finish", "UI_CHECK_UNFINISHED"],
  ["Navigated off the original site to https://other.test/book", "LEFT_SITE"],
  ["OTP blocked at step 5: Twilio filtered the message (30038)", "OTP_TWILIO_BLOCKED"],
  ["OTP required at step 5 but no code arrived: Twilio is not configured", "OTP_NOT_CONFIGURED"],
  ["OTP required at step 5 but no code arrived: the site's send-code request failed", "OTP_FAILED"],
  ["AI planning failed: SyntaxError: Unexpected end of JSON input", "AI_REPLY_CUT"],
  ["AI planning failed: 429 quota exceeded", "AI_COULD_NOT_DECIDE"],
  ["Exceeded max steps (40)", "MAX_STEPS"],
  ["Blocked at step 3: Every action failed - selectors could not be found on the page", "ELEMENT_NOT_FOUND"],
  ["Blocked at step 4: the address dropdown never appeared after both postcodes", "ADDRESS_NOT_FOUND"],
  ["Sent but stuck at step 7: the site answered (200), but the page never moved on", "FORM_SENT_STUCK"],
  ["Blocked at step 8: clicked submit but nothing happened (terms checkbox?)", "BUTTON_NO_RESPONSE"],
  ["Blocked at step 9: the model gave up", "STEP_STUCK"],
  ["The results page opened but stayed blank - the products and prices never loaded", "BLANK_PAGE"],
  ["something nobody has seen before", "UNKNOWN_FAILURE"],
];
for (const [text, want] of corpus) {
  const got = classifyFailure(text)?.code;
  check(`"${text.slice(0, 60)}" -> ${want}`, got === want, got);
}
check("a site server problem wins", classifyFailure("Blocked at step 3: stuck", "POST /wp-admin/admin-ajax.php answered 500")?.code === "SITE_SERVER_ERROR");
check("expired session in the address lookup", classifyFailure("Blocked", "403: Your session has expired")?.code === "ADDRESS_LOOKUP_REJECTED");
check("nothing to explain without a failure", classifyFailure(null) === null);

say("\n## Known-issue fingerprint");
const fp = (s: string) => issueFingerprint("JS_ERROR", s);
check("same problem, other run time: same fingerprint", fp("TypeError at app.js:10 2026-12-16T07:36:47.643Z (12s)") === fp("TypeError at app.js:10 2026-12-17T09:00:00.000Z (3s)"));
check("other test email run id: same fingerprint", fp("sent to qa+abc-123@x.test") === fp("sent to qa+abc-999@x.test"));
check("different problem: different fingerprint", fp("TypeError at app.js:10") !== fp("TypeError at app.js:11"));
check("different code: different fingerprint", issueFingerprint("JS_ERROR", "x") !== issueFingerprint("CONSOLE_ERROR", "x"));
check("8 hex characters", /^[0-9a-f]{8}$/.test(fp("x")));

say(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
process.exit(failures ? 1 : 0);
