import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, funnelTesterFetch } from "@/utils/funnel-tester";
import { apiErrorMessage } from "@/utils/api-error";

// QA test mode (see README-QA-TEST-MODE.md): passes the website page's QA panel
// requests on to the funnel tester. Admins only. Only these tester routes can be
// reached through here; the tester never returns the secret or the API token.
//   GET  /api/funnels/qa/status
//   GET  /api/funnels/qa/messages?run=<runId>
//   POST /api/funnels/qa/test-data/preview
//   POST /api/funnels/qa/test-data/delete   { token }
//   POST /api/funnels/qa/approve            { host, approved, note? }
//   POST /api/funnels/qa/submit-site        { host, allowed, note? }   ("Allow test submits")
const ALLOWED: Record<string, "GET" | "POST"> = {
  status: "GET",
  messages: "GET",
  "test-data/preview": "POST",
  "test-data/delete": "POST",
  approve: "POST",
  "submit-site": "POST",
};

// What each action is called in error messages ("QA test mode · Check set-up: ...")
const ACTION_LABEL: Record<string, string> = {
  status: "Check set-up",
  messages: "Read test emails",
  "test-data/preview": "Clear test data (preview)",
  "test-data/delete": "Clear test data",
  approve: "Approve for live test",
  "submit-site": "Allow test submits",
};

async function forward(request: NextRequest, parts: string[], method: "GET" | "POST") {
  const route = parts.join("/");
  if (ALLOWED[route] !== method) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const where = `QA test mode · ${ACTION_LABEL[route] ?? route}`;
  try {
    const { error } = await requireAdmin();
    if (error) return error;

    const query = route === "messages" ? `?run=${encodeURIComponent(request.nextUrl.searchParams.get("run") ?? "")}` : "";
    const init: RequestInit | undefined =
      method === "POST"
        ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify((await request.json().catch(() => null)) ?? {}) }
        : undefined;
    // Laravel can take a moment (it waits for its own database), so a longer wait than usual
    const res = await funnelTesterFetch(`/qa/${route}${query}`, init, 30000);
    const body = await res.json().catch(() => ({ error: `Funnel tester responded with status ${res.status}` }));
    // The tester's own error (e.g. the Laravel QA API didn't answer), labelled with the action
    if (!res.ok && typeof body?.error === "string") body.error = apiErrorMessage(body.error, where);
    return NextResponse.json(body, { status: res.ok ? 200 : res.status >= 400 && res.status < 500 ? res.status : 502 });
  } catch (error: any) {
    return NextResponse.json({ error: apiErrorMessage(error, where) }, { status: error?.code === "TESTER_OFFLINE" ? 503 : 500 });
  }
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  return forward(request, (await params).path, "GET");
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  return forward(request, (await params).path, "POST");
}
