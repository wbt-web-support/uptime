import { deriveStages, explainFailure, explainIssue, gtmMissing, isCutOff, type Explanation } from "@/utils/funnel-report";

// Every issue of one device's latest test, explained from the issue catalog
// (tester/src/issueCatalog.ts). Used by the website page, the Funnel Test list and the
// site-wide summary, so all three count the same issues.
//
// Only two kinds make a funnel "not working" (as before): the test's own failure, and
// results-page buttons that don't work. Everything else is listed, but doesn't change
// the status. A known issue (Mark as known) never changes the status.

export type IssueDevice = "mobile" | "desktop" | "both";

export interface DeviceResultLike {
  status: string;
  failure: string | null;
  site_problem?: string | null;
  results_buttons?: {
    ok: number;
    total: number;
    failed: string[];
    payment: string;
    payment_note?: string | null;
    list?: { label: string; ok: boolean; note: string }[];
  } | null;
  gtm_found?: boolean | null;
  otp_seen?: boolean;
  pricing?: { status: string; notes: string[] } | null;
  qa_issues?: { code: string; severity: string; what: string; subject: string; step: number | null }[] | null;
}

export interface SiteIssue extends Explanation {
  /** Unique within a page: funnel, device, code and fingerprint */
  key: string;
  device: IssueDevice;
  funnelId?: string;
  funnelLabel?: string;
  /** Names that share this issue, e.g. the products whose Save quote button fails */
  chips?: string[];
  /** Makes the funnel "not working" unless it is known */
  affectsStatus: boolean;
  source: "test" | "qa" | "pricing" | "design";
}

const asSeverity = (s: string): Explanation["severity"] => (s === "Critical" || s === "Warning" || s === "Info" ? s : "Warning");

export function deviceIssues(r: DeviceResultLike | null | undefined, device: IssueDevice, funnel?: { id: string; label: string }): SiteIssue[] {
  if (!r) return [];
  const out: SiteIssue[] = [];
  const add = (e: Explanation, extra: Partial<SiteIssue> & { affectsStatus: boolean; source: SiteIssue["source"] }) => {
    const issue: SiteIssue = {
      ...e,
      ...extra,
      device,
      funnelId: funnel?.id,
      funnelLabel: funnel?.label,
      key: `${funnel?.id ?? ""}|${device}|${e.code}|${e.fingerprint}`,
    };
    // The same issue twice (same code and details) is listed once
    if (!out.some(o => o.key === issue.key)) out.push(issue);
  };

  // 1. Why the test stopped. Safe mode stopping before the submit is a state, not an issue.
  if (r.status !== "passed") {
    const e = explainFailure(r.failure, r.site_problem) ?? explainIssue("UNKNOWN_FAILURE", "The test didn't say why it stopped.");
    // A cut-off test (tester restarted, Stop pressed) is listed, but the website isn't failing for it
    if (!e.notAnIssue) add(e, { affectsStatus: !isCutOff(r.failure), source: e.code === "PRICE_MISMATCH" ? "pricing" : "test" });
  }

  // 2. Results-page buttons that didn't work, grouped: the same button failing the same
  //    way on several products is one issue, with the products as chips
  const buttons = r.results_buttons;
  if (buttons?.list) {
    const groups = new Map<string, { kind: string; note: string; names: string[] }>();
    for (const b of buttons.list.filter(b => !b.ok)) {
      const colon = b.label.indexOf(":");
      const kind = colon > 0 ? b.label.slice(0, colon).trim() : b.label;
      const name = colon > 0 ? b.label.slice(colon + 1).trim() : "";
      const key = `${kind}|${b.note}`;
      if (!groups.has(key)) groups.set(key, { kind, note: b.note, names: [] });
      if (name) groups.get(key)!.names.push(name);
    }
    for (const g of Array.from(groups.values())) {
      const blank = /^results page$/i.test(g.kind);
      add(explainIssue(blank ? "BLANK_PAGE" : "RESULTS_BUTTON_FAILED", `${g.kind}: ${g.note}`, `${g.kind}|${g.note}`), {
        affectsStatus: true,
        source: "test",
        chips: g.names.length ? g.names : undefined,
      });
    }
  } else if (buttons && buttons.failed.length > 0) {
    add(explainIssue("RESULTS_BUTTON_FAILED", "These results-page buttons need a look.", buttons.failed.join("|")), {
      affectsStatus: true,
      source: "test",
      chips: buttons.failed,
    });
  }
  // A step after the form failed without a button to blame (rare): still explained
  if (r.status === "passed" && !out.some(i => i.affectsStatus) && Object.values(deriveStages(r)).includes("failed")) {
    add(explainIssue("RESULTS_BUTTON_FAILED", "A step after the form didn't work."), { affectsStatus: true, source: "test" });
  }

  // 3. Listed, but they don't change the status
  if (buttons?.payment_note && /test key/i.test(buttons.payment)) {
    add(explainIssue("STRIPE_TEST_KEY_ON_LIVE", buttons.payment_note), { affectsStatus: false, source: "test" });
  }
  if (gtmMissing(r)) add(explainIssue("GTM_MISSING"), { affectsStatus: false, source: "test" });
  if (r.pricing?.status === "suspicious") {
    for (const note of r.pricing.notes) add(explainIssue("PRICE_SUSPICIOUS", note, note), { affectsStatus: false, source: "pricing" });
  }
  for (const q of r.qa_issues ?? []) {
    const e = explainIssue(q.code, `${q.step !== null ? `Step ${q.step}: ` : ""}${q.what}`, q.subject);
    add({ ...e, severity: asSeverity(q.severity) }, { affectsStatus: false, source: "qa" });
  }
  return out;
}

/** Is this issue known (quiet)? Supplied by the page from its known-issue memory. */
export type IsKnown = (issue: SiteIssue) => boolean;

/** The device has a problem that makes the funnel "not working" and isn't known. */
export const deviceFailing = (issues: SiteIssue[], isKnown: IsKnown) => issues.some(i => i.affectsStatus && !isKnown(i));

/** The device's status problems are all known: it would be failing, but it's quiet. */
export const deviceKnownOnly = (issues: SiteIssue[], isKnown: IsKnown) =>
  issues.some(i => i.affectsStatus) && issues.filter(i => i.affectsStatus).every(isKnown);

/** Counts for the summary: active issues (Critical and Warning) and known ones. Info notes aren't counted. */
export function countIssues(issues: SiteIssue[], isKnown: IsKnown) {
  let active = 0;
  let known = 0;
  for (const i of issues) {
    if (isKnown(i)) known++;
    else if (i.severity !== "Info") active++;
  }
  return { active, known };
}
