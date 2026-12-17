/**
 * The safety guard: decides, before a run starts, whether it may really submit.
 *
 * A run only submits when ALL of these are true; otherwise it stays in safe mode
 * (stops before the contact details are sent) and the report says why:
 *  1. WBT_ALLOW_LIVE_SUBMIT=true (the existing master switch), and the website is on the
 *     allowed-sites list (WBT_ALLOWED_SUBMIT_HOSTS, default funnels.webuildtrades.com)
 *  2. the secret test identity is set up (WBT_QA_SECRET, WBT_QA_EMAIL_DOMAIN)
 *  3. the Laravel QA API answers and test mode there is fully set up
 *     (on, QA inbox, qa mailer, sender, test phones, qa_messages table)
 *  4. on a LIVE server: the 3 go-live blockers are confirmed (WBT_QA_LIVE_BLOCKERS_CLEARED=true)
 *     and this website was approved for a watched live test submit
 *
 * During the run, contact details may only go to that checked API (see QaRunRecorder),
 * so a site that sends them anywhere else is stopped and reported as CRITICAL.
 */
import { allowedSubmitHosts, isAllowedSubmitHost, isApprovedHost, qaConfig } from "./config";
import { getQaStatus, type QaStatus } from "./laravelApi";

export interface GuardResult {
  ok: boolean;
  environment: "staging" | "live" | null;
  reasons: string[];
  status: QaStatus | null;
}

export async function checkSubmitGuard(startUrl: string): Promise<GuardResult> {
  const cfg = qaConfig();
  const reasons: string[] = [];
  // Checked first and on its own: a website that isn't listed never submits, so the
  // Laravel API isn't even asked
  if (!isAllowedSubmitHost(startUrl)) {
    const host = (() => {
      try {
        return new URL(startUrl).hostname;
      } catch {
        return startUrl;
      }
    })();
    const listed = allowedSubmitHosts();
    reasons.push(
      `${host} is not on the allowed-sites list for real submits (${listed.length ? listed.join(", ") : "the list is empty"}). Switch on "Allow test submits" on its website page (or add it to WBT_ALLOWED_SUBMIT_HOSTS in tester/.env.local) to allow it.`
    );
    return { ok: false, environment: null, reasons, status: null };
  }
  if (!cfg.secretValid) reasons.push("WBT_QA_SECRET is missing or shorter than 16 letters and numbers");
  if (!cfg.emailDomain)
    reasons.push(cfg.emailDomainWrong ? 'WBT_QA_EMAIL_DOMAIN must be a domain only, like "example.com" (no "@")' : "WBT_QA_EMAIL_DOMAIN is not set");

  let status: QaStatus | null = null;
  try {
    status = await getQaStatus();
  } catch (err) {
    reasons.push(err instanceof Error ? err.message : String(err));
  }
  if (status) {
    if (!status.enabled) reasons.push("QA test mode is switched off on the Laravel server");
    if (!status.inbox_set) reasons.push("the QA inbox (QA_TEST_INBOX) is not set on the Laravel server");
    if (!status.qa_mailer_set) reasons.push("the separate qa mailer (QA_MAIL_HOST) is not set on the Laravel server");
    if (!status.mail_from_set) reasons.push("QA_MAIL_FROM is not set on the Laravel server");
    if (!status.phones_set) reasons.push("the test phones (QA_TEST_PHONES) are not set on the Laravel server");
    if (!status.messages_table) reasons.push("the qa_messages table is missing (run the QA migration)");
  }

  const environment = status ? (status.environment === "live" ? "live" : "staging") : null;
  if (environment === "live") {
    if (!cfg.liveBlockersCleared) {
      reasons.push("live server: the go-live blockers (admin filter, Zapier zaps, reports) are not confirmed (WBT_QA_LIVE_BLOCKERS_CLEARED)");
    }
    const host = new URL(startUrl).host;
    if (!isApprovedHost(host)) reasons.push(`live server: ${host} is not approved for a watched live test submit (Approve on the website page)`);
  }

  return { ok: reasons.length === 0, environment, reasons, status };
}
