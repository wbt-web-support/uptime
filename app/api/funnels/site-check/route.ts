import { after, NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/utils/funnel-tester";
import { createAdminClient } from "@/utils/pagespeed";
import { siteOf, startSiteCheck, syncSiteCheck } from "@/utils/site-check";
import { apiErrorMessage } from "@/utils/api-error";

// Whole-website design check: finds the website's pages and checks how each one looks
// on mobile and desktop (see tester/src/siteCheck.ts). Never fills in or submits
// anything. The check belongs to the server: its result is saved even if the page that
// started it is closed.
//   POST { funnelId, maxPages? }  start it for the website of this funnel
//   GET  ?funnelId=               how it's going (saves the result once it's done)
export const maxDuration = 300;

async function funnelOf(supabase: any, funnelId: string | null) {
  if (!funnelId) return null;
  const { data } = await supabase.from("funnels").select("id, url").eq("id", funnelId).maybeSingle();
  return data as { id: string; url: string } | null;
}

export async function POST(request: NextRequest) {
  try {
    const { supabase, error } = await requireAdmin();
    if (error) return error;
    const { funnelId, maxPages } = await request.json();
    const funnel = await funnelOf(supabase, funnelId);
    if (!funnel) return NextResponse.json({ error: "Funnel not found" }, { status: 404 });

    const site = siteOf(funnel.url);
    const job = await startSiteCheck(new URL(funnel.url).origin + "/", Number(maxPages) || undefined);

    // Follow it on the server until its result is saved (at most about an hour)
    after(async () => {
      const db = createAdminClient();
      const giveUpAt = Date.now() + 60 * 60_000;
      while (Date.now() < giveUpAt) {
        await new Promise(r => setTimeout(r, 5000));
        try {
          const latest = await syncSiteCheck(db, funnel.id, site);
          if (!latest || latest.status !== "running") return;
        } catch (err) {
          console.error("[site-check] follow-up failed:", err);
        }
      }
    });

    return NextResponse.json({ job });
  } catch (error: any) {
    console.error("Site check start error:", error);
    return NextResponse.json({ error: apiErrorMessage(error, "Funnel Test · Whole-website design check") }, { status: error?.code === "TESTER_OFFLINE" ? 503 : 500 });
  }
}

export async function GET(request: NextRequest) {
  try {
    const { supabase, error } = await requireAdmin();
    if (error) return error;
    const funnel = await funnelOf(supabase, request.nextUrl.searchParams.get("funnelId"));
    if (!funnel) return NextResponse.json({ error: "Funnel not found" }, { status: 404 });
    return NextResponse.json({ job: await syncSiteCheck(supabase, funnel.id, siteOf(funnel.url)) });
  } catch (error: any) {
    // The tester is off: no check can be running, the page just shows the saved result
    if (error?.code === "TESTER_OFFLINE") return NextResponse.json({ job: null, testerOffline: true });
    return NextResponse.json({ error: apiErrorMessage(error, "Funnel Test · Whole-website design check") }, { status: 500 });
  }
}
