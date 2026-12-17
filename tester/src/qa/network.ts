/**
 * What the test browser lets out, during every run:
 *
 *  - Tracking: hits to Google Analytics, Google Ads and Meta are recorded and NOT sent
 *    (answered with an empty "ok"), so test visits are never counted as conversions.
 *    GTM itself loads (so dataLayer events can be seen), except in QA submit runs against
 *    a LIVE server, where GTM and Meta's script are blocked too and their events are
 *    reported as "could not be verified".
 *  - dataLayer: every dataLayer push (and gtag event) is recorded with its step number.
 *  - CRM: Zapier hooks and HighLevel / LeadConnector calls are recorded and answered with a
 *    fake "success", so the page carries on as normal while nothing reaches the CRM.
 *  - Finance: Kanda / Humm calls are recorded and stopped.
 *  - QA submit runs only: the paid postcode lookup is answered from saved answers
 *    (AA90 1XX, SW1A 1AA and EC1A 1BB), and the contact details may only go to the checked Laravel API
 *    (plus WBT_QA_EXTRA_HOSTS). Anything else carrying them is stopped and reported CRITICAL.
 */
import type { Request } from "playwright";
import { qaApiHost, qaConfig } from "./config";
import { carriesIdentity, type QaIdentity } from "./identity";

export type HitKind = "ga" | "ads" | "meta" | "gtm" | "meta-script" | "crm" | "finance";

export interface BlockedHit {
  kind: HitKind;
  host: string;
  path: string;
  event: string | null;
  step: number;
}

export interface LeakPrevented {
  host: string;
  method: string;
  path: string;
  step: number;
}

export type RouteDecision =
  | { action: "fulfill"; status: number; contentType: string; body: string }
  | { action: "abort" };

const hostIs = (host: string, ...domains: string[]) => domains.some((d) => host === d || host.endsWith(`.${d}`));

/** Which kind of outside call this is (null = an ordinary request). */
export function classifyOutbound(url: URL): HitKind | null {
  const host = url.hostname.toLowerCase();
  const p = url.pathname.toLowerCase();
  if (hostIs(host, "google-analytics.com", "analytics.google.com") || host === "stats.g.doubleclick.net") return "ga";
  if (hostIs(host, "googletagmanager.com")) return /\/(g\/)?collect/.test(p) ? "ga" : "gtm";
  if (hostIs(host, "googleadservices.com", "googlesyndication.com", "doubleclick.net")) return "ads";
  if (/^(www\.)?google\.[a-z.]+$/.test(host) && /^\/(pagead|ccm|rmkt|ads)\//.test(p)) return "ads";
  if (hostIs(host, "facebook.com") && /^\/tr\/?/.test(p)) return "meta";
  if (hostIs(host, "connect.facebook.net")) return "meta-script";
  if (hostIs(host, "hooks.zapier.com", "leadconnectorhq.com", "msgsndr.com", "gohighlevel.com")) return "crm";
  if (hostIs(host, "kanda.co.uk", "shophumm.com", "humm.co.uk", "humm-uk.com")) return "finance";
  return null;
}

/** The event name of a tracking hit, when it carries one. */
function eventNameOf(kind: HitKind, url: URL, body: string | null): string | null {
  const q = url.searchParams;
  if (kind === "ga") {
    const fromBody = body?.match(/(?:^|[&\n])en=([^&\n]+)/)?.[1];
    const name = q.get("en") ?? (fromBody ? decodeURIComponent(fromBody) : null) ?? q.get("ea") ?? q.get("t");
    return name ? `GA: ${name}` : null;
  }
  if (kind === "meta") return q.get("ev") ? `Meta: ${q.get("ev")}` : null;
  if (kind === "ads") {
    const label = q.get("label") ?? url.pathname.split("/").filter(Boolean).pop() ?? null;
    return label ? `Google Ads: ${label}` : null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Saved postcode answers (the same addresses as Laravel's app/QaTestMode/postcodes)
// ---------------------------------------------------------------------------
const SAVED_POSTCODES: Record<string, { id: string; line1: string; number: string; town?: string }[]> = {
  AA901XX: [
    // The address the real lookup gives for the test postcode
    { id: "QA-AA901XX-1", line1: "1 Bridge Street", number: "1", town: "Littletown" },
  ],
  SW1A1AA: [
    { id: "QA-SW1A1AA-1", line1: "Buckingham Palace", number: "" },
    { id: "QA-SW1A1AA-2", line1: "1 The Mall", number: "1" },
  ],
  EC1A1BB: [
    { id: "QA-EC1A1BB-1", line1: "1 St Martin's Le Grand", number: "1" },
    { id: "QA-EC1A1BB-2", line1: "2 St Martin's Le Grand", number: "2" },
  ],
};
const pretty = (pc: string) => `${pc.slice(0, -3)} ${pc.slice(-3)}`;

function jsonOrJsonp(url: URL, data: unknown): RouteDecision {
  const callback = url.searchParams.get("callback");
  const json = JSON.stringify(data);
  return callback && /^[A-Za-z_$][\w$.]*$/.test(callback)
    ? { action: "fulfill", status: 200, contentType: "application/javascript", body: `${callback}(${json});` }
    : { action: "fulfill", status: 200, contentType: "application/json", body: json };
}

/** A saved answer for the paid postcode lookup, or null when this isn't one we have. */
export function postcodeStub(url: URL): RouteDecision | null {
  const host = url.hostname.toLowerCase();
  if (host === "services.3xsoftware.co.uk") {
    if (/\/search\/bypostcode\//i.test(url.pathname)) {
      const pc = (url.searchParams.get("postcode") ?? "").replace(/\s+/g, "").toUpperCase();
      const saved = SAVED_POSTCODES[pc];
      if (!saved) return null;
      return jsonOrJsonp(url, {
        Summaries: saved.map((a) => ({ Id: a.id, StreetAddress: a.line1, Place: a.town ?? "London", PostTown: a.town ?? "London", BuildingNumber: a.number })),
      });
    }
    if (/\/search\/byid\//i.test(url.pathname)) {
      const id = url.searchParams.get("id") ?? "";
      const pc = id.match(/^QA-([A-Z0-9]+)-\d$/)?.[1];
      const found = pc ? SAVED_POSTCODES[pc]?.find((a) => a.id === id) : undefined;
      if (!found || !pc) return null;
      return jsonOrJsonp(url, {
        Address: { Id: id, Company: "", Line1: found.line1, Line2: "", Line3: "", PostTown: found.town ?? "London", County: found.town ? "" : "Greater London", Postcode: pretty(pc) },
      });
    }
  }
  // Laravel's own lookup route: /api/postcode-search/{postcode}
  const m = url.pathname.match(/\/api\/postcode-search\/([^/?#]+)/i);
  if (m) {
    const pc = decodeURIComponent(m[1]).replace(/\s+/g, "").toUpperCase();
    const saved = SAVED_POSTCODES[pc];
    if (!saved) return null;
    return {
      action: "fulfill",
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        message: "Data saved/updated successfully!",
        data: saved.map((a) => ({ postcode_id: a.id, postcode: pretty(pc), street_address: a.line1, place: a.town ?? "London" })),
      }),
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// dataLayer recording: a page script that reports every push to the tester.
// A plain string on purpose (see HIDE_WEBDRIVER_SCRIPT in aiWalker.ts).
// ---------------------------------------------------------------------------
export const DATALAYER_BINDING = "__wbtDataLayer";
export const DATALAYER_INIT_SCRIPT = `(function () {
  if (window.__wbtDlHooked) return;
  window.__wbtDlHooked = true;
  function send(item) {
    try {
      var name = null;
      if (item && typeof item === "object" && typeof item.length !== "number") name = item.event || null;
      else if (item && item[0] === "event") name = "gtag: " + item[1];
      if (name && window.${DATALAYER_BINDING}) window.${DATALAYER_BINDING}(String(name).slice(0, 80));
    } catch (e) {}
  }
  function hook(arr) {
    if (!arr || arr.__wbt) return arr;
    var orig = arr.push;
    arr.push = function () { for (var i = 0; i < arguments.length; i++) send(arguments[i]); return orig.apply(this, arguments); };
    try { Object.defineProperty(arr, "__wbt", { value: true }); } catch (e) {}
    for (var j = 0; j < arr.length; j++) send(arr[j]);
    return arr;
  }
  var dl = hook(window.dataLayer);
  try {
    Object.defineProperty(window, "dataLayer", { configurable: true, get: function () { return dl; }, set: function (v) { dl = hook(v); } });
  } catch (e) {}
})();`;

// ---------------------------------------------------------------------------
// Stripe live SECRET keys (sk_live_..., restricted rk_live_...) must never reach a
// browser: anyone can read them there. Only the publishable key (pk_live_) may.
// The key itself is never stored, printed or shown - only where it was seen.
// ---------------------------------------------------------------------------
export const STRIPE_LIVE_SECRET = /\b[sr]k_live_[0-9A-Za-z]{8,}/;
export const hideStripeSecrets = (s: string) => s.replace(/\b([sr]k_live_)[0-9A-Za-z]+/g, "$1•••");

export interface StripeKeySeen {
  /** "request": the page sent it; "response": the site sent it to the browser */
  where: "request" | "response";
  host: string;
  path: string;
  step: number;
}

// ---------------------------------------------------------------------------
// One run's recorder: decides what each request may do and keeps the evidence.
// ---------------------------------------------------------------------------
export class QaRunRecorder {
  readonly identity: QaIdentity | null;
  readonly environment: "staging" | "live" | null;
  /** The step the walk is on (set by the walker) */
  step = 0;
  /** The test phone of this run (set by the walker) */
  phone: string | null = null;
  readonly blocked: BlockedHit[] = [];
  readonly dataLayer: { event: string; step: number }[] = [];
  readonly leaksPrevented: LeakPrevented[] = [];
  readonly postcodeAnswers: string[] = [];
  readonly allowedSubmitHosts: string[];
  /** Where a Stripe live secret key was seen (never the key) */
  readonly stripeLiveKeys: StripeKeySeen[] = [];
  /** True once the test contact details really reached the checked API (so emails are worth checking) */
  identitySent = false;

  constructor(identity: QaIdentity | null, environment: "staging" | "live" | null) {
    this.identity = identity;
    this.environment = environment;
    this.allowedSubmitHosts = [qaApiHost(), ...qaConfig().extraHosts].filter(Boolean);
  }

  /** In a QA submit run against a live server, GTM and Meta's script are blocked too. */
  get blocksTagManagers(): boolean {
    return !!this.identity && this.environment === "live";
  }

  private stripeKeyAt(where: StripeKeySeen["where"], url: URL): void {
    const path = hideStripeSecrets(url.pathname).slice(0, 120);
    if (this.stripeLiveKeys.length >= 20 || this.stripeLiveKeys.some((k) => k.host === url.host && k.path === path)) return;
    this.stripeLiveKeys.push({ where, host: url.host, path, step: this.step });
  }

  /**
   * Looks for a Stripe live secret key in what the site sent to the browser: its
   * pages, scripts and API replies (text only, up to 3 MB). Called for every response.
   */
  async checkResponse(res: { url(): string; request(): Request; headers(): Record<string, string>; text(): Promise<string> }): Promise<void> {
    try {
      const type = res.request().resourceType();
      if (!["document", "script", "xhr", "fetch"].includes(type)) return;
      if (Number(res.headers()["content-length"] ?? 0) > 3_000_000) return;
      const text = await res.text();
      if (text.length <= 3_000_000 && STRIPE_LIVE_SECRET.test(text)) this.stripeKeyAt("response", new URL(res.url()));
    } catch {
      // body not available (redirect, aborted, closed page) - nothing to check
    }
  }

  recordDataLayer(event: string): void {
    if (this.dataLayer.length < 500) this.dataLayer.push({ event, step: this.step });
  }

  private record(kind: HitKind, url: URL, body: string | null): void {
    if (this.blocked.length >= 300) return;
    this.blocked.push({ kind, host: url.host, path: url.pathname.slice(0, 120), event: eventNameOf(kind, url, body), step: this.step });
  }

  /** What to do with a request. null = let the walker handle it as usual. */
  decide(req: Request, url: URL): RouteDecision | null {
    let body: string | null = null;
    try {
      body = req.postData();
    } catch {
      body = null; // binary body
    }

    // 0. A Stripe live secret key sent by the page (reported, the request goes on as usual)
    if (STRIPE_LIVE_SECRET.test(url.href) || (body !== null && STRIPE_LIVE_SECRET.test(body))) this.stripeKeyAt("request", url);

    // 1. QA submit runs: answer the paid postcode lookup from saved answers
    if (this.identity) {
      const stub = postcodeStub(url);
      if (stub) {
        this.postcodeAnswers.push(`${url.host}${url.pathname}`);
        return stub;
      }
    }

    // 2. Tracking, CRM and finance calls
    const kind = classifyOutbound(url);
    if (kind === "ga" || kind === "ads" || kind === "meta") {
      this.record(kind, url, body);
      return { action: "fulfill", status: 204, contentType: "text/plain", body: "" };
    }
    if ((kind === "gtm" || kind === "meta-script") && this.blocksTagManagers) {
      this.record(kind, url, null);
      return { action: "abort" };
    }
    if (kind === "crm") {
      this.record(kind, url, null);
      // Zapier's own reply shape, so the page carries on exactly as it would
      return {
        action: "fulfill",
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ status: "success", attempt: "qa-test", id: "qa-test", request_id: "qa-test" }),
      };
    }
    if (kind === "finance") {
      this.record(kind, url, null);
      return { action: "abort" };
    }

    // 3. QA submit runs: the contact details may only go to the checked API
    if (this.identity && req.resourceType() !== "document") {
      const host = url.host.toLowerCase();
      const allowed = this.allowedSubmitHosts.some((h) => host === h || host.endsWith(`.${h}`));
      const carries = carriesIdentity(url.href, body, this.identity, this.phone);
      if (carries && allowed) this.identitySent = true;
      if (carries && !allowed) {
        this.leaksPrevented.push({ host: url.host, method: req.method(), path: url.pathname.slice(0, 120), step: this.step });
        return { action: "abort" };
      }
    }
    return null;
  }
}
