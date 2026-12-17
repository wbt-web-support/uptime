// The Full QA report of one website: one document anyone can read later. Built only from
// results already saved (and already redacted): the website check, each funnel's latest
// test, their prices and test cases, and the issues marked as known. Pure functions, no
// requests; the page decides what to pass in.
import { explainIssue } from "@/utils/funnel-report";
import { WHO_LABEL } from "@/tester/src/issueCatalog";
import type { SiteIssue } from "@/utils/site-issues";
import type { CoverageRow, SiteReport } from "@/components/funnel-test/WholeSiteDesign";
import type { FormCaseLite, PriceRowLite } from "@/utils/funnel-tester";

export type ReportDevice = "mobile" | "desktop";
export type BugSeverity = "Critical" | "High" | "Medium" | "Low";

export interface QaFunnelInput {
  id: string;
  label: string;
  url: string;
  status: string | null;
  finishedAt: string | null;
  devices: Partial<Record<ReportDevice, {
    formCases?: FormCaseLite[] | null;
    pricing?: {
      rows?: PriceRowLite[];
      firstPrice?: { step: number | null; text: string | null; contactStep: number | null; beforeContact: boolean | null } | null;
      apiOnly?: number;
      priceSource?: string | null;
    } | null;
  } | null>>;
  /** Every issue of this funnel's latest test, both devices */
  issues: SiteIssue[];
}

export interface QaReportInput {
  host: string;
  site: SiteReport | null;
  siteCheckedAt: string | null;
  funnels: QaFunnelInput[];
  isKnown: (i: SiteIssue) => boolean;
  now?: Date;
}

export interface ReportCase extends FormCaseLite {
  funnel: string;
  device: ReportDevice;
}

export interface ReportPrice extends PriceRowLite {
  funnel: string;
  device: ReportDevice;
}

export interface ReportBug {
  id: string;
  severity: BugSeverity;
  title: string;
  /** Pages or funnels it was seen on */
  places: string[];
  steps: string[];
  expected: string;
  actual: string;
  who: string;
  known: boolean;
  screenshot: string | null;
}

export interface QaReportDoc {
  host: string;
  createdAt: string;
  siteCheckedAt: string | null;
  funnelsTested: { label: string; status: string | null; finishedAt: string | null }[];
  summary: {
    pages: { found: number; checked: number; failed: number; notChecked: number } | null;
    form: { pass: number; fail: number; notChecked: number };
    prices: { pass: number; fail: number; suspicious: number };
    bugs: Record<BugSeverity, number>;
    known: number;
    overall: "Not working" | "Needs fixing" | "Looks good" | "Not enough checked";
    why: string;
  };
  coverage: CoverageRow[];
  coverageNote: string | null;
  cases: ReportCase[];
  prices: ReportPrice[];
  firstPrices: { funnel: string; text: string }[];
  priceSource: string | null;
  bugs: ReportBug[];
  notChecked: { what: string; where: string; reason: string }[];
  fixFirst: { title: string; detail: string; severity: BugSeverity; places: number; who: string }[];
}

const DEVICES: ReportDevice[] = ["mobile", "desktop"];
const RANK: Record<BugSeverity, number> = { Critical: 0, High: 1, Medium: 2, Low: 3 };

// Design problems of the website check, by how much they stop a visitor
const DESIGN_SEVERITY: Record<string, BugSeverity> = {
  "broken-link": "High",
  "broken-image": "Medium",
  overflow: "Medium",
  "console-error": "Medium",
  overlap: "Medium",
  "clipped-text": "Low",
  "small-tap": "Low",
  "small-text": "Low",
  ai: "Low",
};

const severityOf = (i: { severity: string; affectsStatus?: boolean }): BugSeverity =>
  i.severity === "Critical" ? "Critical" : i.severity === "Warning" ? (i.affectsStatus ? "High" : "Medium") : "Low";

// No full phone number in a report people share, not even the website's own
const hidePhones = (t: string) => t.replace(/(?:\+44[\s-]?|\b0)(?:\d[\s-]?){8,9}\d\b/g, (m) => `…${m.replace(/\D/g, "").slice(-4)}`);

export function buildQaReport(input: QaReportInput): QaReportDoc {
  const cases: ReportCase[] = [];
  const prices: ReportPrice[] = [];
  const firstPrices: QaReportDoc["firstPrices"] = [];
  const bugs = new Map<string, ReportBug>();
  let known = 0;
  let priceSource: string | null = null;

  const addBug = (key: string, b: Omit<ReportBug, "id" | "places">, place: string) => {
    const old = bugs.get(key);
    if (old) {
      if (!old.places.includes(place)) old.places.push(place);
      if (RANK[b.severity] < RANK[old.severity]) old.severity = b.severity;
      old.screenshot ||= b.screenshot;
      return;
    }
    bugs.set(key, { id: "", places: [place], ...b, actual: hidePhones(b.actual) });
  };

  for (const f of input.funnels) {
    for (const device of DEVICES) {
      const d = f.devices[device];
      if (!d) continue;
      for (const c of d.formCases ?? []) {
        cases.push({ ...c, funnel: f.label, device });
        if (c.result === "FAIL" && c.code) {
          const e = explainIssue(c.code, c.actual);
          addBug(
            `form|${c.code}`,
            { severity: severityOf({ severity: e.severity, affectsStatus: true }), title: e.title, steps: [c.steps, ...e.steps].filter((s) => s && s !== "-"), expected: c.expected, actual: c.actual, who: WHO_LABEL[e.who], known: false, screenshot: null },
            `${f.label} (${device})`
          );
        }
      }
      for (const r of d.pricing?.rows ?? []) prices.push({ ...r, funnel: f.label, device });
      priceSource ??= d.pricing?.priceSource ?? null;
    }
    const fp = DEVICES.map((d) => f.devices[d]?.pricing?.firstPrice)
      .filter((x) => !!x)
      // A device that saw a price, else one that reached the contact details, says the most
      .sort((a, b) => Number(b!.step !== null) - Number(a!.step !== null) || Number(b!.contactStep !== null) - Number(a!.contactStep !== null))[0] ?? null;
    if (fp) {
      firstPrices.push({
        funnel: f.label,
        text:
          fp.step === null
            ? fp.contactStep
              ? "No price shows before the contact details: prices can only be checked with a real test submit."
              : "No price was seen on any step."
            : `First price (${fp.text}) on step ${fp.step}${fp.beforeContact ? ", before the contact details: safe mode can check it." : `, after the contact details (step ${fp.contactStep}).`}`,
      });
    }
    for (const i of f.issues) {
      if (i.notAnIssue) continue;
      const isKnown = input.isKnown(i);
      if (isKnown) known++;
      addBug(
        `${i.code}|${i.fingerprint}`,
        { severity: severityOf(i), title: i.title, steps: i.steps, expected: "It works for a visitor", actual: i.what, who: WHO_LABEL[i.who], known: isKnown, screenshot: null },
        `${f.label}${i.device === "both" ? "" : ` (${i.device})`}`
      );
    }
  }

  for (const p of input.site?.problems ?? []) {
    const e = explainIssue(p.code ?? "DESIGN_AI_NOTE", p.text);
    addBug(
      `design|${p.key}`,
      { severity: DESIGN_SEVERITY[p.kind] ?? "Low", title: e.title, steps: e.steps, expected: "It works and reads well on every page", actual: p.text, who: WHO_LABEL[e.who], known: false, screenshot: p.screenshot },
      `${p.pages[0]?.path ?? "?"}${p.pages.length > 1 ? ` and ${p.pages.length - 1} more (pages and devices)` : ""}`
    );
  }

  const bugList = Array.from(bugs.values()).sort((a, b) => Number(a.known) - Number(b.known) || RANK[a.severity] - RANK[b.severity] || b.places.length - a.places.length);
  bugList.forEach((b, i) => (b.id = `BUG-${String(i + 1).padStart(2, "0")}`));

  const coverage = input.site?.coverage ?? [];
  const pages = input.site
    ? input.site.coverageCounts ?? { found: input.site.pages.length, checked: input.site.pages.length, failed: 0, notChecked: 0 }
    : null;

  const notChecked: QaReportDoc["notChecked"] = [];
  if (!input.site) notChecked.push({ what: "Every page of the website", where: input.host, reason: "The website check hasn't been run yet." });
  for (const r of coverage) if (r.status === "not checked") notChecked.push({ what: `Page ${r.path}`, where: r.url, reason: r.reason });
  const ncCases = new Map<string, { test: string; reason: string; where: Set<string> }>();
  for (const c of cases) {
    if (c.result !== "NOT CHECKED") continue;
    const k = `${c.test}|${c.actual}`;
    const row = ncCases.get(k) ?? { test: c.test, reason: c.actual, where: new Set<string>() };
    row.where.add(`${c.funnel} (${c.device})`);
    ncCases.set(k, row);
  }
  for (const r of Array.from(ncCases.values())) notChecked.push({ what: r.test, where: Array.from(r.where).join(", "), reason: r.reason });
  for (const f of input.funnels) {
    if (!f.status) notChecked.push({ what: "The whole quote form", where: f.label, reason: "This funnel hasn't been tested yet." });
    else if (DEVICES.every((d) => !f.devices[d]?.formCases)) notChecked.push({ what: "Quote form test cases", where: f.label, reason: "Its last test ran before this report existed: run the test again." });
    for (const d of DEVICES) {
      const n = f.devices[d]?.pricing?.apiOnly ?? 0;
      if (n) notChecked.push({ what: `${n} product price${n === 1 ? "" : "s"} from the API`, where: `${f.label} (${d})`, reason: "The pages the test reached never showed these products, so their prices couldn't be compared." });
    }
  }
  notChecked.push(
    { what: "Coupon codes, negative or very large quantities", where: "All funnels", reason: "The quote forms have no field for them; the tester picks from the options shown." },
    { what: "A price changed in the Laravel dashboard shows on the site", where: input.host, reason: "It needs a real price to be changed, which the tester never does without your OK." }
  );

  const bugCounts: Record<BugSeverity, number> = { Critical: 0, High: 0, Medium: 0, Low: 0 };
  for (const b of bugList) if (!b.known) bugCounts[b.severity]++;
  const count = (r: string) => cases.filter((c) => c.result === r).length;
  const priceCount = (r: string) => prices.filter((p) => p.result === r).length;
  const anythingChecked = (pages?.checked ?? 0) > 0 || cases.length > 0;
  const overall: QaReportDoc["summary"]["overall"] = !anythingChecked
    ? "Not enough checked"
    : bugCounts.Critical > 0 || input.funnels.some((f) => f.status === "failed")
      ? "Not working"
      : bugCounts.High > 0 || count("FAIL") > 0 || priceCount("FAIL") > 0
        ? "Needs fixing"
        : "Looks good";
  const parts = [
    bugCounts.Critical ? `${bugCounts.Critical} critical bug${bugCounts.Critical === 1 ? "" : "s"}` : "",
    bugCounts.High ? `${bugCounts.High} high` : "",
    count("FAIL") ? `${count("FAIL")} form check${count("FAIL") === 1 ? "" : "s"} failed` : "",
    priceCount("FAIL") ? `${priceCount("FAIL")} wrong price${priceCount("FAIL") === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  const why = !anythingChecked ? "Run the full QA check first." : parts.length ? parts.join(", ") + "." : "No critical or high problems found in what was checked.";

  return {
    host: input.host,
    createdAt: (input.now ?? new Date()).toISOString(),
    siteCheckedAt: input.siteCheckedAt,
    funnelsTested: input.funnels.map((f) => ({ label: f.label, status: f.status, finishedAt: f.finishedAt })),
    summary: {
      pages,
      form: { pass: count("PASS"), fail: count("FAIL"), notChecked: count("NOT CHECKED") },
      prices: { pass: priceCount("PASS"), fail: priceCount("FAIL"), suspicious: priceCount("SUSPICIOUS") },
      bugs: bugCounts,
      known,
      overall,
      why,
    },
    coverage,
    coverageNote: input.site && !input.site.coverage ? "This website check ran before the pages-checked list existed: run it again to see which pages were not checked." : null,
    cases,
    prices,
    firstPrices,
    priceSource,
    bugs: bugList,
    notChecked,
    fixFirst: bugList.filter((b) => !b.known).slice(0, 8).map((b) => ({ title: b.title, detail: b.actual.split("\n")[0].slice(0, 160), severity: b.severity, places: b.places.length, who: b.who })),
  };
}

// ---------------------------------------------------------------------------
// The same report as one standalone HTML file (no links to the dashboard)
// ---------------------------------------------------------------------------
const esc = (v: unknown) =>
  String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "never");
const money = (n: number | null) => (n === null ? "-" : `£${n.toLocaleString("en-GB", { maximumFractionDigits: 2 })}`);

/** images: screenshot path -> small data: URI (made by the page). */
export function qaReportHtml(d: QaReportDoc, images: Record<string, string> = {}): string {
  const table = (head: string[], rows: string[][], empty: string) =>
    rows.length ? `<div class="scroll"><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : `<p>${esc(empty)}</p>`;
  const tag = (r: string) => `<span class="t ${r === "PASS" || r === "checked" ? "ok" : r === "FAIL" || r === "failed" || r === "Critical" ? "bad" : r === "High" || r === "SUSPICIOUS" ? "warn" : "muted"}">${esc(r)}</span>`;
  const s = d.summary;
  const p = s.pages;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>QA report: ${esc(d.host)}</title>
<style>
body{margin:0;font:16px/1.5 system-ui,sans-serif;color:#1c1c1c;background:#fff}
main{max-width:1100px;margin:0 auto;padding:24px 16px 60px}
h1{font-size:30px;margin:0 0 4px}h2{font-size:21px;margin:32px 0 10px;border-top:1px solid #ddd;padding-top:18px}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:14px}th,td{text-align:left;vertical-align:top;padding:7px 8px;border-bottom:1px solid #e5e5e5}
th{background:#f6f6f6}.t{font-size:12px;font-weight:600;padding:2px 7px;border-radius:99px;white-space:nowrap}
.ok{background:#dcfce7;color:#166534}.bad{background:#fee2e2;color:#991b1b}.warn{background:#fef3c7;color:#92400e}.muted{background:#eee;color:#444}
.box{border:1px solid #ddd;border-radius:10px;padding:14px 16px;margin:12px 0}.sum{display:flex;flex-wrap:wrap;gap:18px}.sum b{display:block;font-size:22px}
img{max-width:220px;border:1px solid #ddd}.note{color:#555;font-size:14px}
@media print{h2{break-after:avoid}}
</style></head><body><main>
<h1>QA report: ${esc(d.host)}</h1>
<p class="note">Made ${esc(when(d.createdAt))}. Website checked: ${esc(when(d.siteCheckedAt))}. ${d.funnelsTested.map((f) => `${esc(f.label)}: ${esc(when(f.finishedAt))}`).join(" · ")}</p>

<h2>1. Summary</h2>
<div class="box"><p><b>Overall: ${esc(s.overall)}</b> - ${esc(s.why)}</p>
<div class="sum">
<div>Pages found<b>${p ? p.found : "-"}</b></div><div>Pages checked<b>${p ? p.checked : "-"}</b></div><div>Pages not checked<b>${p ? p.notChecked + p.failed : "-"}</b></div>
<div>Form checks passed<b>${s.form.pass}</b></div><div>Form checks failed<b>${s.form.fail}</b></div><div>Form checks not done<b>${s.form.notChecked}</b></div>
<div>Prices right<b>${s.prices.pass}</b></div><div>Prices wrong<b>${s.prices.fail}</b></div><div>Prices to check<b>${s.prices.suspicious}</b></div>
</div></div>

<h2>2. Pages checked</h2>
${d.coverageNote ? `<p class="note">${esc(d.coverageNote)}</p>` : ""}
${table(["Page", "Address", "Status", "Result", "Why / notes"], d.coverage.map((r) => [esc(r.title || r.path), esc(r.url), tag(r.status), esc(r.result), esc(r.reason)]), "No website check yet.")}

<h2>3. Quote form test cases</h2>
${table(["Funnel", "Test", "Steps", "Expected", "What happened", "Result"], d.cases.map((c) => [esc(`${c.funnel} (${c.device})`), esc(c.test), esc(c.steps), esc(c.expected), esc(c.actual), tag(c.result)]), "No funnel has been tested with test cases yet.")}

<h2>4. Prices</h2>
${d.priceSource ? `<p class="note">${esc(d.priceSource)}</p>` : ""}
${d.firstPrices.map((f) => `<p>${esc(f.funnel)}: ${esc(f.text)}</p>`).join("")}
${table(["Funnel", "Item", "API price", "Page price", "Expected", "Result", "Notes"], d.prices.map((r) => [esc(`${r.funnel} (${r.device})`), esc(r.item), money(r.apiPrice), esc(r.pageText ?? money(r.pagePrice)), money(r.expected), tag(r.result), esc(r.note)]), "No product prices were compared: no prices were shown on the steps the tests reached.")}

<h2>5. Bugs</h2>
${table(["ID", "Severity", "Problem", "Where", "Steps to reproduce / fix", "Expected", "What happened", "Who", "Screenshot"], d.bugs.map((b) => [esc(b.id), tag(b.severity) + (b.known ? " " + tag("known") : ""), esc(b.title), esc(b.places.slice(0, 6).join("; ") + (b.places.length > 6 ? ` and ${b.places.length - 6} more` : "")), b.steps.map((x, i) => `${i + 1}. ${esc(x)}`).join("<br>"), esc(b.expected), esc(b.actual), esc(b.who), b.screenshot && images[b.screenshot] ? `<img src="${images[b.screenshot]}" alt="Screenshot of ${esc(b.title)}">` : "-"]), "No bugs found.")}

<h2>6. Not checked, and why</h2>
${table(["What", "Where", "Why"], d.notChecked.map((r) => [esc(r.what), esc(r.where), esc(r.reason)]), "Everything was checked.")}

<h2>7. What to fix first</h2>
${d.fixFirst.length ? `<ol>${d.fixFirst.map((f) => `<li>${tag(f.severity)} ${esc(f.title)}: ${esc(f.detail)} (${f.places} place${f.places === 1 ? "" : "s"}; ${esc(f.who)})</li>`).join("")}</ol>` : "<p>Nothing urgent.</p>"}
</main></body></html>`;
}
