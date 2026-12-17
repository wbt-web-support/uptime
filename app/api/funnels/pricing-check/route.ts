import { after, NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/utils/funnel-tester";
import { createAdminClient } from "@/utils/pagespeed";
import { pricingRulesFor, startPricingCheck, syncPricingCheck } from "@/utils/pricing-check";
import { apiErrorMessage } from "@/utils/api-error";

// Pricing and conditions check: walks each path of the funnel's pricing rules file
// (tester/pricing-rules) and compares the prices shown with the expected ones, in code.
// The check belongs to the server: its result is saved even if the page is closed.
//   POST { funnelId }   start it
//   GET  ?funnelId=     rules found for the funnel + how the check is going
export const maxDuration = 300;

async function funnelOf(supabase: any, funnelId: string | null) {
  if (!funnelId) return null;
  const { data } = await supabase.from("funnels").select("id, url, name, domain_id").eq("id", funnelId).maybeSingle();
  return data as { id: string; url: string; name: string; domain_id: string | null } | null;
}

export async function POST(request: NextRequest) {
  try {
    const { supabase, error } = await requireAdmin();
    if (error) return error;
    const { funnelId } = await request.json();
    const funnel = await funnelOf(supabase, funnelId);
    if (!funnel) return NextResponse.json({ error: "Funnel not found" }, { status: 404 });

    const job = await startPricingCheck(supabase, funnel);

    // Follow it on the server until its result is saved (at most about 3 hours: each
    // path is a full walk, and walks on the same website run one at a time)
    after(async () => {
      const db = createAdminClient();
      const giveUpAt = Date.now() + 3 * 60 * 60_000;
      while (Date.now() < giveUpAt) {
        await new Promise(r => setTimeout(r, 5000));
        try {
          const latest = await syncPricingCheck(db, funnel.id, funnel.url);
          if (!latest || latest.status !== "running") return;
        } catch (err) {
          console.error("[pricing-check] follow-up failed:", err);
        }
      }
    });

    return NextResponse.json({ job });
  } catch (error: any) {
    console.error("Pricing check start error:", error);
    return NextResponse.json({ error: apiErrorMessage(error, "Funnel Test · Pricing check") }, { status: error?.code === "TESTER_OFFLINE" ? 503 : 500 });
  }
}

export async function GET(request: NextRequest) {
  try {
    const { supabase, error } = await requireAdmin();
    if (error) return error;
    const funnel = await funnelOf(supabase, request.nextUrl.searchParams.get("funnelId"));
    if (!funnel) return NextResponse.json({ error: "Funnel not found" }, { status: 404 });
    const [rules, job] = await Promise.all([pricingRulesFor(funnel.url), syncPricingCheck(supabase, funnel.id, funnel.url)]);
    return NextResponse.json({ rules, job });
  } catch (error: any) {
    // The tester is off: no check can be running, the page just shows the saved result
    if (error?.code === "TESTER_OFFLINE") return NextResponse.json({ rules: undefined, job: null, testerOffline: true });
    return NextResponse.json({ error: apiErrorMessage(error, "Funnel Test · Pricing check") }, { status: 500 });
  }
}
