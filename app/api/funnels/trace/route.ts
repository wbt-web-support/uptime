import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, funnelTesterFetch } from "@/utils/funnel-tester";
import { apiErrorMessage } from "@/utils/api-error";

// Download a run's Playwright trace from the funnel tester. Open it with
// "npx playwright show-trace trace.zip" or at https://trace.playwright.dev
export async function GET(request: NextRequest) {
  try {
    const { error } = await requireAdmin();
    if (error) return error;

    const path = request.nextUrl.searchParams.get("path");
    if (!path || !/[\\/]trace\.zip$/.test(path)) {
      return NextResponse.json({ error: "A trace.zip path is required" }, { status: 400 });
    }
    // Traces can be tens of MB, so allow longer than the usual request
    const res = await funnelTesterFetch(`/trace?path=${encodeURIComponent(path)}`, undefined, 120_000);
    if (!res.ok) {
      return NextResponse.json(
        { error: res.status === 404 ? "This trace no longer exists on the funnel tester" : `Funnel tester responded with status ${res.status}` },
        { status: res.status === 404 ? 404 : 502 }
      );
    }
    return new NextResponse(res.body, {
      headers: { "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="trace.zip"' },
    });
  } catch (error: any) {
    return NextResponse.json({ error: apiErrorMessage(error, "Funnel Test · Test recording") }, { status: 500 });
  }
}
