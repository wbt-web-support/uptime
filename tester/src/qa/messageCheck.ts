/**
 * After a QA submit run: reads the copies Laravel kept of this run's emails
 * (GET /api/qa/messages?run=<RUNID>) and checks them.
 *
 *  - Owner email created (the client's "new enquiry" email)          missing = CRITICAL
 *  - Admin copy (Cc on the owner email)                              missing = Warning
 *  - Customer email created (the confirmation to the test email)     missing = Warning
 *  - Each email: has the test name, a price where expected, and working-looking links
 *  - Leak check: every copy must say "sent to the QA inbox". A blocked email, or one that
 *    went anywhere else, is CRITICAL.
 */
import type { IssueCode } from "../issueCatalog";
import { qaConfig } from "./config";
import { getQaMessages, type QaMessageCopy } from "./laravelApi";

export type Severity = "Critical" | "Warning" | "Info";

export interface MessageCheckLine {
  /** The issue code a FAIL of this check shows as (see issueCatalog.ts) */
  code: IssueCode;
  check: string;
  result: "PASS" | "FAIL";
  severity: Severity;
  detail: string;
}

export interface MessageSummary {
  role: string;
  subject: string;
  status: string;
  wouldHaveGoneTo: string[];
  cc: string[];
}

export interface MessageCheck {
  checked: boolean;
  /** Why it wasn't checked (when checked is false) */
  reason: string | null;
  messages: MessageSummary[];
  lines: MessageCheckLine[];
}

const BAD_LINK = /^(#|javascript:|mailto:$)|undefined|null|localhost|127\.0\.0\.1|example\.(com|org|test)|\{\{|%7B%7B/i;

function linksOf(html: string | null, text: string | null): string[] {
  const out = new Set<string>();
  for (const m of (html ?? "").matchAll(/href\s*=\s*["']([^"']*)["']/gi)) out.add(m[1].trim());
  for (const m of (text ?? "").matchAll(/https?:\/\/[^\s<>"')]+/gi)) out.add(m[0]);
  return [...out];
}

const textOf = (m: QaMessageCopy) => `${m.subject ?? ""}\n${m.body_text ?? ""}\n${(m.body_html ?? "").replace(/<[^>]+>/g, " ")}`;

/** Checks one email's content: the test name, a price (owner emails) and its links. */
function contentLines(m: QaMessageCopy, label: string): MessageCheckLine[] {
  const lines: MessageCheckLine[] = [];
  const text = textOf(m);
  const hasName = /\bwbt\b/i.test(text);
  lines.push({
    code: "EMAIL_NO_TEST_NAME",
    check: `${label}: contains the test name ("wbt support")`,
    result: hasName ? "PASS" : "FAIL",
    severity: "Warning",
    detail: hasName ? "found" : "the customer's name is missing from this email",
  });
  if (m.role === "owner") {
    const hasPrice = /£\s?\d|&pound;\s?\d|\bGBP\s?\d/i.test(`${text}\n${m.body_html ?? ""}`);
    lines.push({
      code: "EMAIL_NO_PRICE",
      check: `${label}: shows a price`,
      result: hasPrice ? "PASS" : "FAIL",
      severity: "Info",
      detail: hasPrice ? "found" : "no £ amount in this email (fine if this funnel has no price)",
    });
  }
  const links = linksOf(m.body_html, m.body_text);
  const bad = links.filter((l) => !l || BAD_LINK.test(l) || !/^(https?:|mailto:|tel:)/i.test(l));
  lines.push({
    code: "EMAIL_BAD_LINKS",
    check: `${label}: links look valid`,
    result: bad.length ? "FAIL" : "PASS",
    severity: "Warning",
    detail: bad.length ? `broken-looking links: ${bad.slice(0, 5).join(" | ")}` : `${links.length} link(s), none empty or placeholder`,
  });
  return lines;
}

/** Waits up to waitMs for the run's emails to appear, then checks them. */
export async function checkCapturedMessages(runId: string, waitMs = 60000): Promise<MessageCheck> {
  const lines: MessageCheckLine[] = [];
  let messages: QaMessageCopy[] = [];
  const until = Date.now() + waitMs;
  try {
    for (;;) {
      messages = await getQaMessages(runId);
      const roles = new Set(messages.map((m) => m.role));
      if ((roles.has("owner") && roles.has("customer")) || Date.now() >= until) break;
      await new Promise((r) => setTimeout(r, 5000));
    }
  } catch (err) {
    return { checked: false, reason: `couldn't read the captured emails: ${err instanceof Error ? err.message : err}`, messages: [], lines };
  }

  const inbox = qaConfig().inbox;
  const owner = messages.filter((m) => m.role === "owner");
  const customer = messages.filter((m) => m.role === "customer");

  lines.push({
    code: "EMAIL_OWNER_MISSING",
    check: "Owner email created",
    result: owner.length ? "PASS" : "FAIL",
    severity: "Critical",
    detail: owner.length ? `${owner.length} email(s): ${owner.map((m) => `"${m.subject}"`).join(", ")}` : "no email for the website owner was created: the client would not hear about this lead",
  });
  const adminCc = owner.flatMap((m) => m.original_cc);
  lines.push({
    code: "EMAIL_ADMIN_CC_MISSING",
    check: "Admin copy (Cc) on the owner email",
    result: adminCc.length ? "PASS" : "FAIL",
    severity: "Warning",
    detail: adminCc.length ? `would have gone to ${adminCc.length} admin address(es)` : "no admin copy (fine only if this client has no admin/Cc address set)",
  });
  lines.push({
    code: "EMAIL_CUSTOMER_MISSING",
    check: "Customer email created",
    result: customer.length ? "PASS" : "FAIL",
    severity: "Warning",
    detail: customer.length ? `${customer.length} email(s): ${customer.map((m) => `"${m.subject}"`).join(", ")}` : "no confirmation email to the customer was created",
  });

  messages.forEach((m, i) => lines.push(...contentLines(m, `${m.role} email ${i + 1} ("${(m.subject ?? "").slice(0, 60)}")`)));

  // Leak check: every copy must have gone to the QA inbox only
  for (const m of messages) {
    const label = `${m.role} email "${(m.subject ?? "").slice(0, 60)}"`;
    if (m.status === "blocked") {
      lines.push({ code: "EMAIL_LEAK", check: `Leak check: ${label}`, result: "FAIL", severity: "Critical", detail: `blocked by the QA block (${m.reason ?? "no reason"}): check the QA mailer and inbox settings` });
    } else if (m.status !== "sent_to_qa_inbox" || !m.sent_to || (inbox && m.sent_to.toLowerCase() !== inbox)) {
      lines.push({ code: "EMAIL_LEAK", check: `Leak check: ${label}`, result: "FAIL", severity: "Critical", detail: `went to "${m.sent_to ?? "?"}" instead of the QA inbox` });
    } else {
      lines.push({ code: "EMAIL_LEAK", check: `Leak check: ${label}`, result: "PASS", severity: "Critical", detail: "sent to the QA inbox only" });
    }
  }

  return {
    checked: true,
    reason: null,
    messages: messages.map((m) => ({ role: m.role, subject: m.subject ?? "", status: m.status, wouldHaveGoneTo: m.original_to, cc: m.original_cc })),
    lines,
  };
}
