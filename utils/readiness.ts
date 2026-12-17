import { funnelTypeOf } from "@/tester/src/qa/expectedEvents";
import type { IssueCode } from "@/tester/src/issueCatalog";

// "Ready for real test?": the checklist on each website page. A test submission is only
// allowed when every item is green. Each red item names its issue code, so the page can
// show what to do and who does it from the issue catalog (tester/src/issueCatalog.ts).
// Nothing here shows a secret, a token or a full phone number: the tester only says
// whether each one is set, and gives phone numbers as labels.

/** What GET /api/funnels/qa/status returns (tester/src/server.ts, /qa/status) */
export interface QaStatus {
  tester: {
    secretSet: boolean;
    emailDomainSet: boolean;
    /** Set but not a bare domain (e.g. a full email address) */
    emailDomainWrong?: boolean;
    apiHost: string | null;
    apiTokenSet: boolean;
    inboxSet: boolean;
    liveBlockersCleared: boolean;
    liveSubmitAsked: boolean;
    allowedSubmitHosts?: string[];
    /** The part of allowedSubmitHosts that comes from tester/.env.local */
    envAllowedSubmitHosts?: string[];
    /** Websites whose "Allow test submits" switch is on */
    submitSites?: Record<string, { allowedAt: string; note?: string }>;
    approvedHosts: Record<string, { approvedAt: string; note?: string }>;
    otp?: { labels: string[]; total: number; availableNow: number; allCapped: boolean };
    expectedEvents?: Record<string, number>;
  };
  laravel: {
    enabled: boolean;
    environment: string;
    inbox_set: boolean;
    qa_mailer_set: boolean;
    mail_from_set?: boolean;
    phones_set?: boolean;
    messages_table: boolean;
    stripe_test_key: boolean;
  } | null;
  laravelError: string | null;
}

export interface ReadyItem {
  key: string;
  label: string;
  ok: boolean;
  /** Shown next to the item: what was found (never a secret) */
  note?: string;
  /** For a red item: the catalog entry that says what to do and who does it */
  issueCode?: IssueCode;
}

const readyItem = (issueCode: IssueCode, key: string, label: string, ok: boolean, note?: string): ReadyItem => ({ key, label, ok, note, ...(ok ? {} : { issueCode }) });

const bare = (host: string) => host.toLowerCase().replace(/^www\./, "");

/** The checklist for one website; funnelUrls are its funnels (for their tracking types). */
export function readinessItems(status: QaStatus | null, host: string, funnelUrls: string[]): ReadyItem[] {
  if (!status) return [];
  const t = status.tester;
  const l = status.laravel;
  const site = bare(host);
  const allowed = (t.allowedSubmitHosts ?? []).some(h => site === h || site.endsWith(`.${h}`));
  const items: ReadyItem[] = [
    readyItem("HOST_NOT_ALLOWED", "allowed", "Test submits allowed on this website", allowed, allowed ? undefined : 'Switch on "Allow test submits" above'),
    readyItem("LIVE_SUBMIT_OFF", "live", "Live submits switched on (WBT_ALLOW_LIVE_SUBMIT)", t.liveSubmitAsked),
    readyItem("QA_SECRET_MISSING", "secret", "QA test secret set", t.secretSet),
    readyItem("QA_TOKEN_MISSING", "token", "QA API address and token set", !!t.apiHost && t.apiTokenSet),
    readyItem("QA_EMAIL_DOMAIN_MISSING", "domain", "QA test email domain set", t.emailDomainSet, t.emailDomainWrong ? 'Must be a domain only, like "example.com" (no "@")' : undefined),
    readyItem(
      "QA_API_UNREACHABLE",
      "api",
      "QA API reachable (staging)",
      !!l,
      l ? `answered: ${l.environment === "live" ? "LIVE server" : "staging"}` : (status.laravelError ?? "no answer")
    ),
  ];

  if (l) {
    const missing = [
      !l.enabled && "test mode is off",
      !l.inbox_set && "no QA inbox",
      !l.qa_mailer_set && "no QA mail server",
      l.mail_from_set === false && "no QA sender address",
      l.phones_set === false && "no test phones",
      !l.messages_table && "qa_messages table missing",
    ].filter(Boolean) as string[];
    items.push(readyItem("QA_LARAVEL_NOT_READY", "laravel", "QA test mode set up in Laravel", missing.length === 0, missing.length ? `Missing: ${missing.join(", ")}` : undefined));
  }
  items.push(readyItem("STRIPE_TEST_NOT_CONFIRMED", "stripe", "Stripe test mode confirmed", !!l?.stripe_test_key, l ? undefined : "unknown until the QA API answers"));

  const otp = t.otp;
  const otpOk = !!otp && otp.total > 0 && !otp.allCapped;
  items.push(
    readyItem(
      "OTP_POOL_EMPTY",
      "otp",
      "Test phone numbers available",
      otpOk,
      otp ? (otp.total ? `${otp.labels.join(", ")}${otp.allCapped ? " (all used up for today)" : ` · ${otp.availableNow} free now`}` : "none set") : "unknown"
    )
  );

  // Tracking: every funnel type on this website has expected events (or the default list does)
  const counts = t.expectedEvents ?? {};
  const types = Array.from(new Set(funnelUrls.map(u => funnelTypeOf(u))));
  const emptyTypes = types.filter(type => !((counts[type] ?? 0) > 0 || (counts.default ?? 0) > 0));
  items.push(
    readyItem(
      "EXPECTED_EVENTS_EMPTY",
      "tracking",
      "Tracking: expected events filled in",
      types.length > 0 && emptyTypes.length === 0 && !!t.expectedEvents,
      emptyTypes.length ? `Empty for: ${emptyTypes.join(", ")}` : undefined
    )
  );

  // A live Laravel server needs the blockers done and this website approved
  if (l?.environment === "live") {
    items.push(readyItem("LIVE_BLOCKERS_NOT_CLEARED", "blockers", "Live server: go-live blockers done", t.liveBlockersCleared));
    items.push(readyItem("SITE_NOT_APPROVED", "approved", "Live server: website approved for a watched test", !!t.approvedHosts?.[site]));
  }
  return items;
}

/** One line for a disabled button's tooltip: the red items, by name. */
export const notReadyReason = (items: ReadyItem[]) => {
  const red = items.filter(i => !i.ok);
  return red.length ? `Not ready for a real test: ${red.map(i => i.label).join("; ")}.` : "";
};
