/**
 * QA test mode settings for the Funnel Tester, read from tester/.env.local.
 * Read at call time, so a changed setting is used by the next run.
 *
 *   WBT_QA_SECRET          the secret part of the test email qa+<SECRET>-<RUNID>@<domain>
 *                          (same value as QA_TEST_SECRET in Laravel). Never logged or shown.
 *   WBT_QA_EMAIL_DOMAIN    the domain of the test email (same as QA_TEST_EMAIL_DOMAIN)
 *   WBT_QA_API_URL         Laravel's base URL, the part before /api (e.g. https://staging-api.example.com/public)
 *   WBT_QA_API_TOKEN       same value as QA_API_TOKEN in Laravel
 *   WBT_QA_INBOX           optional: the QA inbox, to double-check where test emails went
 *   WBT_QA_EXTRA_HOSTS     hosts that may also receive the contact details (comma separated).
 *                          Default: nuotp.webuildapi.com (the SMS code service, texts our pool numbers only)
 *   WBT_QA_LIVE_BLOCKERS_CLEARED  "true" only when the 3 go-live blockers are done (see README)
 *   WBT_ALLOWED_SUBMIT_HOSTS  the only websites where a run may really submit (comma separated).
 *                          Default: funnels.webuildtrades.com. A listed host also covers its
 *                          subdomains. Any other website always stays in safe mode.
 */
import path from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const list = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

export const MIN_SECRET_LENGTH = 16;

// A bare domain such as "webuildtrades.com": not an email address, no "@", no "http"
export const isEmailDomain = (d: string) => /^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(d);

export function qaConfig() {
  const secret = process.env.WBT_QA_SECRET ?? "";
  const domain = (process.env.WBT_QA_EMAIL_DOMAIN ?? "").trim().toLowerCase();
  return {
    secret,
    secretValid: secret.length >= MIN_SECRET_LENGTH && /^[A-Za-z0-9]+$/.test(secret),
    // Empty unless it is a bare domain, so a wrong value (e.g. "test@site.com") is never used
    emailDomain: isEmailDomain(domain) ? domain : "",
    emailDomainWrong: domain !== "" && !isEmailDomain(domain),
    apiUrl: (process.env.WBT_QA_API_URL ?? "").trim().replace(/\/+$/, ""),
    apiToken: process.env.WBT_QA_API_TOKEN ?? "",
    inbox: (process.env.WBT_QA_INBOX ?? "").trim().toLowerCase(),
    extraHosts: process.env.WBT_QA_EXTRA_HOSTS === undefined ? ["nuotp.webuildapi.com"] : list(process.env.WBT_QA_EXTRA_HOSTS),
    liveBlockersCleared: process.env.WBT_QA_LIVE_BLOCKERS_CLEARED === "true",
  };
}

// ---------------------------------------------------------------------------
// Allowed-sites list: real submits (live submit and QA test submit) only happen on
// these websites. Everything else stays in safe mode, whatever the other settings say.
// The list is WBT_ALLOWED_SUBMIT_HOSTS in tester/.env.local plus every website whose
// "Allow test submits" switch is on (website page; saved in qa-submit-sites.json).
// ---------------------------------------------------------------------------
export const DEFAULT_ALLOWED_SUBMIT_HOSTS = ["funnels.webuildtrades.com"];

/** The websites listed in tester/.env.local (or the default) */
export function envAllowedSubmitHosts(): string[] {
  const raw = process.env.WBT_ALLOWED_SUBMIT_HOSTS;
  return raw === undefined ? DEFAULT_ALLOWED_SUBMIT_HOSTS : list(raw).map((h) => h.replace(/^www\./, ""));
}

/** Every website where a real submit may happen: .env.local's list plus the switched-on ones */
export function allowedSubmitHosts(): string[] {
  return Array.from(new Set([...envAllowedSubmitHosts(), ...Object.keys(submitSites())]));
}

/** Is this URL's website on the allowed-sites list? (exact host or one of its subdomains) */
export function isAllowedSubmitHost(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return false;
  }
  return allowedSubmitHosts().some((h) => host === h || host.endsWith(`.${h}`));
}

/** The host of the Laravel API that test mode was checked on ("" when not set). */
export function qaApiHost(): string {
  try {
    return new URL(qaConfig().apiUrl).host.toLowerCase();
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------------
// "Allow test submits" switch on the website page. Off by default for every website.
// Switching it on only puts the website on the allowed-sites list: every other check
// (live submit, secret, Laravel QA API, leak blocking) still applies.
// ---------------------------------------------------------------------------
const submitSitesFile = () => path.join(dataDir(), "qa-submit-sites.json");
export const isHostName = (host: string) => /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(host);

export function submitSites(): Record<string, { allowedAt: string; note?: string }> {
  try {
    const all = JSON.parse(readFileSync(submitSitesFile(), "utf-8"));
    // Only real host names count, so a damaged file can't allow everything
    return Object.fromEntries(Object.entries(all ?? {}).filter(([h]) => isHostName(h))) as Record<string, { allowedAt: string; note?: string }>;
  } catch {
    return {};
  }
}

export function setSubmitSite(host: string, allowed: boolean, note?: string): void {
  const key = hostKey(host);
  if (!isHostName(key)) throw new Error("host must be a website's host name, e.g. example.co.uk");
  const all = submitSites();
  if (allowed) all[key] = { allowedAt: new Date().toISOString(), ...(note ? { note } : {}) };
  else delete all[key];
  mkdirSync(dataDir(), { recursive: true });
  writeFileSync(submitSitesFile(), JSON.stringify(all, null, 2));
}

// ---------------------------------------------------------------------------
// Sites approved for watched live test submits ("Approve" on the website page).
// Approve only means: this site may do a live test submit, with someone watching.
// ---------------------------------------------------------------------------
const dataDir = () => process.env.DATA_DIR ?? path.join(__dirname, "..", "..");
const approvedFile = () => path.join(dataDir(), "qa-approved-hosts.json");
const hostKey = (host: string) => host.replace(/^www\./, "").toLowerCase();

export function approvedHosts(): Record<string, { approvedAt: string; note?: string }> {
  try {
    return JSON.parse(readFileSync(approvedFile(), "utf-8"));
  } catch {
    return {};
  }
}

export function isApprovedHost(host: string): boolean {
  return !!approvedHosts()[hostKey(host)];
}

export function setApprovedHost(host: string, approved: boolean, note?: string): void {
  const all = approvedHosts();
  if (approved) all[hostKey(host)] = { approvedAt: new Date().toISOString(), ...(note ? { note } : {}) };
  else delete all[hostKey(host)];
  mkdirSync(dataDir(), { recursive: true });
  writeFileSync(approvedFile(), JSON.stringify(all, null, 2));
}
