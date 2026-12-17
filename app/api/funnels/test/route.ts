import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, startFunnelTest, startUiCheck, parseViewports, checkCanStart, claimFunnelTest } from "@/utils/funnel-tester";
import { runTestInBackground } from "@/utils/funnel-test-job";
import { apiErrorMessage } from "@/utils/api-error";

// Start a test of one funnel. The test belongs to the server from here on: it keeps
// going (and its result is saved) even if the page that started it is closed. The
// page only polls /api/funnels/test/status for news (see utils/funnel-test-job.ts).
//
// Body:
//   funnelId
//   viewports          ["mobile", "desktop"] by default
//   landingCheck       true = first click every "Get a quote" button on the landing page
//                      (nothing is sent), then test the quote form
//   withUiCheck        older option: run the landing check alongside the test instead
//   testResultsButtons click the results-page buttons after the submit (default true)
//   ignoreCooldown     skip the "tested less than a day ago" rule (a person confirmed it)
//
// With live submits switched on in the tester (and the safety guard passing), each
// device sends the form; otherwise the walk stops just before sending.
export const maxDuration = 300;

export async function POST(request: NextRequest) {
  try {
    const { supabase, error } = await requireAdmin();
    if (error) return error;

    const {
      funnelId,
      viewports: rawViewports,
      landingCheck = false,
      withUiCheck = !landingCheck,
      testResultsButtons = true,
      ignoreCooldown = false,
    } = await request.json();
    if (!funnelId) {
      return NextResponse.json({ error: "Funnel ID is required" }, { status: 400 });
    }
    const viewports = parseViewports(rawViewports);

    // Use the stored URL rather than one sent by the browser
    const { data: funnel, error: funnelError } = await supabase
      .from("funnels")
      .select("id, name, url, domain_id, test_status, ui_status")
      .eq("id", funnelId)
      .single();

    // PGRST116 = no row came back; anything else is a real database error worth showing
    if (funnelError && funnelError.code !== "PGRST116") throw funnelError;
    if (!funnel) {
      return NextResponse.json({ error: "Funnel not found" }, { status: 404 });
    }
    if (funnel.test_status === "running") {
      return NextResponse.json({ error: "A test is already running for this funnel" }, { status: 409 });
    }

    if (landingCheck) {
      // Landing page check first: the test is claimed now (the page shows "Running..."),
      // the landing check starts, and the background job does the rest
      await checkCanStart(supabase, funnel.id, ignoreCooldown === true);
      const claimed = await claimFunnelTest(supabase, funnel.id);
      if (!claimed) {
        return NextResponse.json({ error: "A test is already running for this funnel" }, { status: 409 });
      }
      let landingStarted = false;
      if (funnel.ui_status !== "running") {
        try {
          await startUiCheck(supabase, funnel);
          landingStarted = true;
        } catch (uiError) {
          // The landing check is extra: if it can't start, the quote form test still runs
          console.error("Landing page check failed to start:", uiError);
        }
      } else {
        landingStarted = true; // one is already running: the job waits for it
      }
      runTestInBackground(funnel, viewports, { landingCheck: true, testResultsButtons: testResultsButtons !== false });
      return NextResponse.json({ success: true, started_at: claimed.startedAt, viewports, landing_check: landingStarted });
    }

    const { runId, startedAt } = await startFunnelTest(supabase, funnel, viewports, testResultsButtons !== false, ignoreCooldown === true);
    runTestInBackground(funnel, viewports, { landingCheck: false, testResultsButtons: testResultsButtons !== false });

    // The UI check is a bonus here: if it can't start, the funnel test still runs
    let uiStarted = false;
    if (withUiCheck && funnel.ui_status !== "running") {
      try {
        await startUiCheck(supabase, funnel);
        uiStarted = true;
      } catch (uiError) {
        console.error("UI check alongside funnel test failed to start:", uiError);
      }
    }

    return NextResponse.json({ success: true, run_id: runId, started_at: startedAt, viewports, ui_started: uiStarted });
  } catch (error: any) {
    console.error("Funnel test start error:", error);
    return NextResponse.json(
      { error: apiErrorMessage(error, "Funnel Test · Run test") },
      { status: 500 }
    );
  }
}
