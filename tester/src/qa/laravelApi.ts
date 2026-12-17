/**
 * Talks to the QA endpoints of the Laravel API (app/QaTestMode/QaApiController.php):
 *   GET  /api/qa/status, GET /api/qa/messages?run=, POST /api/qa/test-data/preview|delete
 * Every call sends "Authorization: Bearer <WBT_QA_API_TOKEN>". Laravel answers 404 when the
 * token is wrong or test mode is off, so that's reported as "not reachable or not switched on".
 */
import { qaConfig } from "./config";

export interface QaStatus {
  enabled: boolean;
  environment: string;
  inbox_set: boolean;
  qa_mailer_set: boolean;
  mail_from_set: boolean;
  phones_set: boolean;
  store_copies: boolean;
  messages_table: boolean;
  postcode_stub: boolean;
  stripe_test_key: boolean;
  require_stripe_test_key: boolean;
  cleanup_days: number;
}

export interface QaMessageCopy {
  id: number;
  run_id: string | null;
  channel: string;
  role: "owner" | "customer" | string;
  status: "sent_to_qa_inbox" | "blocked" | string;
  reason: string | null;
  request_path: string | null;
  original_to: string[];
  original_cc: string[];
  original_bcc: string[];
  sent_to: string | null;
  subject: string | null;
  body_text: string | null;
  body_html: string | null;
  created_at: string | null;
}

export interface TestDataPreview {
  tables: Record<string, number>;
  kept: Record<string, string>;
  total: number;
  token: string;
}

export class QaApiError extends Error {}

async function call<T>(pathAndQuery: string, init?: RequestInit): Promise<T> {
  const cfg = qaConfig();
  if (!cfg.apiUrl || !cfg.apiToken) {
    throw new QaApiError("The QA API isn't set up in the tester (WBT_QA_API_URL and WBT_QA_API_TOKEN).");
  }
  let res: Response;
  try {
    res = await fetch(`${cfg.apiUrl}/api/qa/${pathAndQuery}`, {
      ...init,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiToken}`,
        ...(init?.headers ?? {}),
      },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new QaApiError(`Couldn't reach the QA API at ${new URL(cfg.apiUrl).host}: ${err instanceof Error ? err.message : err}`);
  }
  if (res.status === 404) {
    throw new QaApiError("The QA API answered 404: test mode is off on that server, the URL is wrong, or the token doesn't match.");
  }
  const body = (await res.json().catch(() => null)) as any;
  if (!res.ok) throw new QaApiError(body?.error ?? body?.message ?? `The QA API answered ${res.status}.`);
  return body as T;
}

export const getQaStatus = () => call<QaStatus>("status");

export const getQaMessages = (runId: string) =>
  call<{ run: string; messages: QaMessageCopy[] }>(`messages?run=${encodeURIComponent(runId)}`).then((r) => r.messages);

export const previewTestData = () => call<TestDataPreview>("test-data/preview", { method: "POST", body: "{}" });

export const deleteTestData = (token: string) =>
  call<{ deleted: Record<string, number>; total: number }>("test-data/delete", { method: "POST", body: JSON.stringify({ token }) });
