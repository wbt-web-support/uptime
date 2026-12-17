import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, funnelTesterFetch } from "@/utils/funnel-tester";
import { apiErrorMessage } from "@/utils/api-error";

// The test phone numbers every funnel test shares: sends used in the current window,
// cooldown left, and whether live submits are switched on (see tester/src/otpPool.ts)
async function forward(init?: RequestInit) {
  try {
    const { error } = await requireAdmin();
    if (error) return error;

    const res = await funnelTesterFetch("/otp-pool", init);
    const body = await res.json().catch(() => ({ error: `Funnel tester responded with status ${res.status}` }));
    return NextResponse.json(body, { status: res.ok ? 200 : res.status === 400 ? 400 : 502 });
  } catch (error: any) {
    return NextResponse.json({ error: apiErrorMessage(error, "Funnel Test · Test phone numbers") }, { status: error?.code === "TESTER_OFFLINE" ? 503 : 500 });
  }
}

export async function GET() {
  return forward();
}

// Body: { numbers: ["+44..."] } to change the list, { numbers: null } for .env.local's
export async function PUT(request: NextRequest) {
  const body = await request.json().catch(() => null);
  if (!body || !("numbers" in body)) {
    return NextResponse.json({ error: "numbers is required" }, { status: 400 });
  }
  return forward({
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ numbers: body.numbers }),
  });
}
