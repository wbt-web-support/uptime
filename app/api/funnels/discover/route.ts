import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/utils/funnel-tester";
import { discoverAndAddFunnels } from "@/utils/funnel-discovery";
import { apiErrorMessage } from "@/utils/api-error";

// Looks through client sites for their quote funnels (boiler, ASHP, air con, solar,
// battery...) and adds any not already listed. Reads public pages only; nothing is
// submitted. Pass domainId to check one client, or nothing to check them all
// (every client in Domains and every website added by hand).
//
// The search always starts from the website's homepage: the address typed in may be
// one quote form, which doesn't link to the website's other funnels.
export const maxDuration = 300;

export async function POST(request: NextRequest) {
  try {
    const { supabase, error } = await requireAdmin();
    if (error) return error;

    const { domainId, site } = await request.json().catch(() => ({}));

    // A website added by hand: { site: { name, url } } - its funnels get no client
    if (site?.url) {
      let url: URL;
      try {
        url = new URL(/^https?:\/\//i.test(site.url) ? site.url : `https://${site.url}`);
      } catch {
        return NextResponse.json({ error: "Please enter a valid landing page URL" }, { status: 400 });
      }
      const result = await discoverAndAddFunnels(supabase, [
        {
          id: null,
          domain_name: url.hostname.replace(/^www\./, ""),
          display_name: String(site.name || "").trim() || url.hostname,
          uptime_url: `${url.origin}/`,
        },
      ]);
      return NextResponse.json({ success: true, ...result });
    }

    let query = supabase.from("domains").select("id, domain_name, display_name, uptime_url");
    if (domainId) query = query.eq("id", domainId);
    const { data: domains, error: domainsError } = await query;
    if (domainsError) throw domainsError;

    // Websites added by hand (no client) are searched too, unless one of the clients
    // above already covers the same website
    let manual: { id: null; domain_name: string; display_name: string; uptime_url: string }[] = [];
    if (!domainId) {
      const { data: manualFunnels, error: manualError } = await supabase.from("funnels").select("name, url").is("domain_id", null);
      if (manualError) throw manualError;
      const bare = (h: string) => h.toLowerCase().replace(/^www\./, "");
      const clientHosts = new Set((domains || []).map(d => bare(d.domain_name)));
      const byHost = new Map<string, { id: null; domain_name: string; display_name: string; uptime_url: string }>();
      for (const f of manualFunnels || []) {
        try {
          const u = new URL(f.url);
          const host = bare(u.hostname);
          if (clientHosts.has(host) || byHost.has(host)) continue;
          byHost.set(host, { id: null, domain_name: host, display_name: String(f.name).split(" - ")[0] || host, uptime_url: `${u.origin}/` });
        } catch {
          // skip a malformed stored URL
        }
      }
      manual = Array.from(byHost.values());
    }

    const result = await discoverAndAddFunnels(supabase, [...(domains || []), ...manual]);
    return NextResponse.json({ success: true, ...result });
  } catch (error: any) {
    console.error("Funnel discovery error:", error);
    return NextResponse.json(
      { error: apiErrorMessage(error, "Funnel Test · Find funnels") },
      { status: 500 }
    );
  }
}
