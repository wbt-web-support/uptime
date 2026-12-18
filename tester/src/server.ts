import express from "express";
import cors from "cors";
import path from "node:path";
import { timingSafeEqual } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { walkFunnel, checkPageUi, liveSubmitAllowed, type CtaCheckResult, type GrammarIssue, type QuoteButtonResult } from "./aiWalker";
import { logger } from "./logger";
import { createOtpSession, getOtpPool, otpLimits, parseNumbers, type OtpSession } from "./otpPool";
import { quickCheckFunnel } from "./quickCheck";
import { checkWholeSite, DEFAULT_MAX_PAGES } from "./siteCheck";
import { checkPath, rulesFor, type PathCheck } from "./pricing";
// QA test mode (see README-QA-TEST-MODE.md)
import { addConsoleFilter, deepRedact, installConsoleRedaction, redactSecret } from "./qa/identity";
import { hideNumbers, hideNumbersDeep, numberLabel } from "./phoneMask";
import { isCareful, markCareful, needsCare, paceFor, type Pace } from "./pacing";
import { checkSubmitGuard } from "./qa/guard";
import { EXPECTED_EVENTS } from "./qa/expectedEvents";
import { hideStripeSecrets } from "./qa/network";
import { allowedSubmitHosts, approvedHosts, envAllowedSubmitHosts, isApprovedHost, qaApiHost, qaConfig, setApprovedHost, setSubmitSite, submitSites } from "./qa/config";
import { deleteTestData, getQaMessages, getQaStatus, previewTestData } from "./qa/laravelApi";

try {
  process.loadEnvFile(path.join(__dirname, "..", ".env.local"));
} catch {
  // no .env.local - fine if config is set some other way
}
// From here on, nothing printed to the console can show the secret test email
installConsoleRedaction();
// ...and no test phone number either: "Number 1 (…9700)" instead (see phoneMask.ts)
addConsoleFilter(hideNumbers);
// A Stripe live secret key a site leaks (reported as Critical) is never printed or saved
addConsoleFilter(hideStripeSecrets);

const PORT = process.env.PORT ?? 4000;
// On Railway the app folder is wiped on every redeploy (including the one a
// variable change triggers), taking every saved report and screenshot with
// it - point DATA_DIR at a mounted Volume to keep them.
const DATA_DIR = process.env.DATA_DIR ?? path.join(__dirname, "..");
const REPORT_DIR = path.join(DATA_DIR, "reports");
const SCREENSHOT_ROOT = path.join(DATA_DIR, "screenshots");
// Comma-separated list, e.g. "https://funnel-tester-three.vercel.app,http://localhost:3000"
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? "*")
  .split(",")
  .map((o) => o.trim());

const app = express();
app.use(
  cors({
    origin: ALLOWED_ORIGINS.includes("*") ? true : ALLOWED_ORIGINS,
  })
);
app.use(express.json());

// Every request in, with its outcome (status + duration) once it finishes -
// without this, a request that fails before reaching a route's own error
// handling (bad JSON body, CORS rejection, etc.) left no trace anywhere.
app.use((req, res, next) => {
  const start = Date.now();
  res.on("finish", () => {
    const durationMs = Date.now() - start;
    const line = `${req.method} ${req.originalUrl} -> ${res.statusCode} (${durationMs}ms)`;
    if (res.statusCode >= 500) logger.error(line);
    else if (res.statusCode >= 400) logger.warn(line);
    else logger.info(line);
  });
  next();
});

// Shared secret for every endpoint except /health. Without it, anyone who can
// reach this server can start runs (each submits a real lead on a client's site),
// point Chrome at any URL, and read the screenshots back. Callers send it as
// "Authorization: Bearer <key>". Unset = open, which is only fine on your own PC.
const API_KEY = process.env.FUNNEL_TESTER_API_KEY;

function keyMatches(given: string | undefined): boolean {
  if (!API_KEY || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(API_KEY);
  return a.length === b.length && timingSafeEqual(a, b);
}

app.use((req, res, next) => {
  if (!API_KEY || req.path === "/health") {
    next();
    return;
  }
  const header = req.headers.authorization;
  const given = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined;
  if (!keyMatches(given)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  next();
});

// Every JSON answer (live progress, results, the number pool) shows the test phone
// numbers as labels and never the QA secret. Numbers are only ever typed in, never sent back.
app.use((_req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body?: unknown) => json(hideNumbersDeep(deepRedact(body)));
  next();
});

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || "funnel";
}

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/reports", (_req, res) => {
  let files: string[] = [];
  try {
    files = readdirSync(REPORT_DIR).filter((f) => f.endsWith(".json"));
  } catch {
    res.json({ reports: [] });
    return;
  }

  const reports = files
    .map((file) => {
      try {
        const content = JSON.parse(readFileSync(path.join(REPORT_DIR, file), "utf-8"));
        return {
          file,
          timestamp: file.replace(".json", ""),
          names: content.map((r: { name?: string; startUrl?: string }) => r.name || r.startUrl || ""),
          total: content.length,
          passed: content.filter((r: { completed: boolean }) => r.completed).length,
        };
      } catch {
        return null;
      }
    })
    .filter((r): r is NonNullable<typeof r> => r !== null)
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp));

  res.json({ reports });
});

// Flattened, richer view of every entry across every saved report - powers
// the dashboard's "Issues" overview page, which needs the actual failure
// reason and UI issue count per run, not just the pass/total count /reports
// gives.
app.get("/reports-detail", (_req, res) => {
  let files: string[] = [];
  try {
    files = readdirSync(REPORT_DIR).filter((f) => f.endsWith(".json"));
  } catch {
    res.json({ entries: [] });
    return;
  }

  interface Entry {
    file: string;
    name: string;
    url: string;
    viewport: string;
    timestamp: string;
    completed: boolean;
    failure: string | null;
    uiIssueCount: number;
    gtmPresentThroughout: boolean;
    gtagPresentThroughout: boolean;
    knownLimitation: boolean;
    limitationReason: string | null;
  }

  // Distinguishes "the site/an external service has a real, confirmed
  // constraint we can't fix from our code" from "our tool actually failed" -
  // established from real debugging this project: Twilio's own anti-fraud
  // system redacts OTP codes before they ever reach us (Error 30038, not
  // something any code change here can work around), and some sites'
  // own client-side JS silently reformats/corrupts a field after we fill it
  // (we now detect and correct that, but the site may still reject the
  // result depending on what it does with the corrected value).
  function detectKnownLimitation(
    failure: string | null,
    steps: Array<{ actionWarnings?: string[] }>
  ): { knownLimitation: boolean; limitationReason: string | null } {
    if (failure && /OTP blocked at step \d+ by Twilio's content filter/i.test(failure)) {
      return {
        knownLimitation: true,
        limitationReason:
          "Twilio is redacting the OTP code before it reaches us (Error 30038) - needs Twilio Support to lift this restriction, not a code fix.",
      };
    }
    if (failure && /OTP required at step \d+ but no code arrived/i.test(failure)) {
      return {
        knownLimitation: true,
        limitationReason:
          "No OTP SMS reached our Twilio number in time - the site may not have sent it (e.g. its own \"too many OTP requests\" rate limit) or may have rejected the number.",
      };
    }
    if (failure && /Navigated off the original site/i.test(failure)) {
      return {
        knownLimitation: true,
        limitationReason: "The site itself navigated to a different domain mid-funnel.",
      };
    }
    const reformatWarning = steps
      .flatMap((s) => s.actionWarnings ?? [])
      .find((w) => /was reformatted/i.test(w));
    if (reformatWarning) {
      return {
        knownLimitation: true,
        limitationReason: `The site's own JS reformatted a field after filling it (auto-corrected, but the site may still reject the result): ${reformatWarning}`,
      };
    }
    return { knownLimitation: false, limitationReason: null };
  }

  const entries: Entry[] = [];
  for (const file of files) {
    try {
      const content = JSON.parse(readFileSync(path.join(REPORT_DIR, file), "utf-8"));
      for (const r of content) {
        const steps = Array.isArray(r.steps) ? r.steps : [];
        const uiIssueCount = steps.reduce(
          (sum: number, s: { uiIssues?: string[] }) => sum + (s.uiIssues?.length ?? 0),
          0
        );
        const { knownLimitation, limitationReason } = detectKnownLimitation(r.failure ?? null, steps);
        entries.push({
          file,
          name: r.name ?? r.startUrl,
          url: r.startUrl,
          viewport: r.viewport ?? "desktop",
          timestamp: file.replace(/\.json$/, ""),
          completed: !!r.completed,
          failure: r.failure ?? null,
          uiIssueCount,
          gtmPresentThroughout: !!r.gtmPresentThroughout,
          gtagPresentThroughout: !!r.gtagPresentThroughout,
          knownLimitation,
          limitationReason,
        });
      }
    } catch {
      // skip unreadable/malformed report file
    }
  }

  entries.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  res.json({ entries });
});

app.get("/reports/:file", (req, res) => {
  const { file } = req.params;
  if (!/^[\w.-]+\.json$/.test(file)) {
    res.status(400).json({ error: "Invalid report file name" });
    return;
  }
  try {
    const content = readFileSync(path.join(REPORT_DIR, file), "utf-8");
    res.setHeader("Content-Type", "application/json");
    // Reports written before numbers were hidden still have them: hide them on the way out
    res.send(hideStripeSecrets(hideNumbers(redactSecret(content))));
  } catch {
    res.status(404).json({ error: "Report not found" });
  }
});

app.get("/screenshot", (req, res) => {
  const requested = req.query.path;
  if (typeof requested !== "string") {
    res.status(400).json({ error: "Missing path" });
    return;
  }
  const resolved = path.resolve(requested);
  if (!resolved.startsWith(SCREENSHOT_ROOT + path.sep) && resolved !== SCREENSHOT_ROOT) {
    res.status(403).json({ error: "Path not allowed" });
    return;
  }
  try {
    const data = readFileSync(resolved);
    res.setHeader("Content-Type", "image/png");
    res.send(data);
  } catch {
    res.status(404).json({ error: "Screenshot not found" });
  }
});

// The Playwright trace of a run, to open with "npx playwright show-trace" or at
// https://trace.playwright.dev. Same rule as screenshots: only files in that folder.
app.get("/trace", (req, res) => {
  const requested = typeof req.query.path === "string" ? path.resolve(req.query.path) : "";
  if (!requested.startsWith(SCREENSHOT_ROOT + path.sep) || path.basename(requested) !== "trace.zip") {
    res.status(403).json({ error: "Path not allowed" });
    return;
  }
  res.download(requested, "trace.zip", { dotfiles: "allow" }, (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: "Trace not found" });
  });
});

interface RunStatus {
  status: "running" | "completed" | "failed";
  messages: string[];
  reportFile?: string;
  completed?: boolean;
  error?: string;
}

// In-memory only - fine for a single-instance server, and a run's live
// status doesn't need to survive a restart the way saved reports do.
const runStatuses = new Map<string, RunStatus>();

app.post("/run", (req, res) => {
  const { url, name } = req.body ?? {};
  if (!url) {
    res.status(400).json({ error: "Missing url" });
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    res.status(400).json({ error: "Invalid url" });
    return;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    res.status(400).json({ error: "url must be http or https" });
    return;
  }

  const displayName: string = name || url;
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const screenshotDir = path.join(SCREENSHOT_ROOT, `${slugify(displayName)}-${timestamp}`);
  const runId = timestamp;

  const status: RunStatus = { status: "running", messages: [] };
  runStatuses.set(runId, status);

  // Not awaited - responds with the runId immediately so the client can
  // poll for live progress instead of blocking on the whole walk (which
  // can take minutes) with no feedback.
  walkFunnel(url, {
    screenshotDir,
    otp: otpSessionFor(url, { onWaiting: (note) => note && status.messages.push(note) }),
    onProgress: (msg) => status.messages.push(msg),
  })
    .then((result) => {
      mkdirSync(REPORT_DIR, { recursive: true });
      const reportFile = `${timestamp}.json`;
      writeFileSync(
        path.join(REPORT_DIR, reportFile),
        hideStripeSecrets(hideNumbers(JSON.stringify([{ name: displayName, ...result }], null, 2)))
      );
      status.status = "completed";
      status.reportFile = reportFile;
      status.completed = result.completed;
    })
    .catch((err) => {
      status.status = "failed";
      status.error = `Walk crashed: ${err}`;
      logger.error(`walk crashed for runId ${runId} (${url})`, err);
    });

  res.status(202).json({ runId });
});

app.get("/run/:runId/status", (req, res) => {
  const status = runStatuses.get(req.params.runId);
  if (!status) {
    res.status(404).json({ error: "Unknown runId" });
    return;
  }
  res.json(status);
});

interface ViewportRunStatus {
  status: "queued" | "running" | "completed" | "failed";
  messages: string[];
  reportFile?: string;
  completed?: boolean;
  error?: string;
  screenshotDir?: string;
  // Every test number is at its limit: the run is paused until one is free again
  waitingForOtpCapacity?: boolean;
  // Filled in when status is requested, so the dashboard can show what the
  // bot is looking at right now.
  latestScreenshot?: string;
}

function newestScreenshotIn(dir: string): string | undefined {
  try {
    let newest: { file: string; mtime: number } | undefined;
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".png")) continue;
      const mtime = statSync(path.join(dir, file)).mtimeMs;
      if (!newest || mtime > newest.mtime) newest = { file, mtime };
    }
    return newest ? path.join(dir, newest.file) : undefined;
  } catch {
    return undefined; // folder not created yet
  }
}

function newViewportRunStatus(): ViewportRunStatus {
  return { status: "queued", messages: [] };
}

type Viewport = "desktop" | "mobile";

interface BatchItemStatus {
  url: string;
  name: string;
  // Which of the site's funnels to enter from this (home)page, see walkFunnel
  entryHint?: string;
  // Only the viewports chosen for this batch are present.
  runs: Partial<Record<Viewport, ViewportRunStatus>>;
}

function parseViewports(raw: unknown): Viewport[] {
  if (raw === undefined) return ["mobile", "desktop"];
  if (!Array.isArray(raw) || raw.length === 0 || raw.some((v) => v !== "desktop" && v !== "mobile")) {
    throw new Error('viewports must be a non-empty array of "desktop" and/or "mobile"');
  }
  // Mobile first, then desktop with the same answers
  return (["mobile", "desktop"] as Viewport[]).filter((v) => raw.includes(v));
}

interface BatchStatus {
  items: BatchItemStatus[];
  currentIndex: number;
  done: boolean;
  // Set by POST /batch/:batchId/cancel; the running walk stops at its next step
  cancelled?: boolean;
}

const MAX_BATCH_SIZE = 20;

// Safe mode: mobile and desktop at the same time (pacing.ts), sharing the random choice of
// answers. Real submits: mobile first, then desktop, so desktop can repeat mobile's answers
// and one test number is enough. FUNNEL_PARALLEL_DEVICES=true / false decides it for both.

// The test numbers, their limits and every code send live in otpPool.ts, shared by all
// websites and both devices.

// ---------------------------------------------------------------------------
// Which test number each website's SMS codes actually reach. A site's own SMS
// service (often its own Twilio Verify) can stop sending to one number after
// several codes in a day - seen on a real site: codes to one number went missing
// all afternoon while the other number got them straight away. A number whose code
// went missing for a site is avoided for that site for a while.
// ---------------------------------------------------------------------------
const SITE_NUMBER_BACKOFF_HOURS = Number(process.env.FUNNEL_SITE_NUMBER_BACKOFF_HOURS || 6);
const SITE_NUMBERS_FILE = path.join(DATA_DIR, "otp-site-numbers.json");
type SiteNumberLog = Record<string, Record<string, { missingAt?: string; receivedAt?: string }>>;

const siteKey = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return url;
  }
};

function readSiteNumbers(): SiteNumberLog {
  try {
    return JSON.parse(readFileSync(SITE_NUMBERS_FILE, "utf-8"));
  } catch {
    return {};
  }
}

function recordSiteNumberOutcomes(url: string, outcomes: Record<string, "received" | "missing"> | undefined) {
  if (!outcomes || Object.keys(outcomes).length === 0) return;
  const log = readSiteNumbers();
  const site = (log[siteKey(url)] ??= {});
  const now = new Date().toISOString();
  for (const [number, outcome] of Object.entries(outcomes)) {
    site[number] = { ...site[number], [outcome === "received" ? "receivedAt" : "missingAt"]: now };
    if (outcome === "missing") logger.info(`SMS code from ${siteKey(url)} never reached ${number} - using another number for this site for ${SITE_NUMBER_BACKOFF_HOURS}h`);
  }
  try {
    writeFileSync(SITE_NUMBERS_FILE, JSON.stringify(log, null, 2));
  } catch (err) {
    logger.error("could not save which numbers each site's SMS codes reach", err);
  }
}

// The site's code went missing on this number recently, and hasn't arrived there since
function siteAvoidsNumber(url: string, number: string): boolean {
  const entry = readSiteNumbers()[siteKey(url)]?.[number];
  if (!entry?.missingAt) return false;
  if (entry.receivedAt && entry.receivedAt > entry.missingAt) return false;
  return Date.now() - new Date(entry.missingAt).getTime() < SITE_NUMBER_BACKOFF_HOURS * 3600_000;
}

// How long ago this site last texted a code to this number (Infinity: never). Off by
// default: one number is used for every site until it reaches its limit. Some sites
// refuse a second code to the same number within minutes (seen on Cambridge Solar: 409,
// then the page hung on "Loading...") - set FUNNEL_SITE_NUMBER_GAP_MIN=15 to keep that
// many minutes between two codes from one site to one number.
const SITE_NUMBER_GAP_MIN = Number(process.env.FUNNEL_SITE_NUMBER_GAP_MIN || 0);
function siteTextedAgoMs(url: string, number: string): number {
  const at = readSiteNumbers()[siteKey(url)]?.[number]?.receivedAt;
  return at ? Date.now() - new Date(at).getTime() : Infinity;
}
const siteTextedRecently = (url: string, number: string) => siteTextedAgoMs(url, number) < SITE_NUMBER_GAP_MIN * 60_000;

// Numbers Twilio has refused to send verification codes to ("The destination phone
// number has been temporarily blocked by Twilio" - its anti-fraud block after many
// codes in a short time). Shown as a warning on the dashboard, and the number isn't
// used meanwhile - every refused send makes Twilio keep the block longer. Twilio
// says Fraud Guard blocks last from 5 minutes to 12 hours, so after 12 hours the
// number is tried again.
const BLOCKED_NUMBERS_FILE = path.join(DATA_DIR, "otp-blocked.json");
const BLOCK_SHOWN_HOURS = 12;

function readBlockedNumbers(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(BLOCKED_NUMBERS_FILE, "utf-8"));
  } catch {
    return {};
  }
}

function writeBlockedNumbers(blocked: Record<string, string>) {
  try {
    writeFileSync(BLOCKED_NUMBERS_FILE, JSON.stringify(blocked, null, 2));
  } catch (err) {
    logger.error("could not save blocked numbers", err);
  }
}

function recordBlockedNumber(phoneNumber: string) {
  writeBlockedNumbers({ ...readBlockedNumbers(), [phoneNumber]: new Date().toISOString() });
  logger.info(`Twilio has temporarily blocked ${phoneNumber} from receiving verification codes`);
}

// A code later reached the number: the block is over
function clearBlockedNumber(phoneNumber: string) {
  const blocked = readBlockedNumbers();
  if (!blocked[phoneNumber]) return;
  delete blocked[phoneNumber];
  writeBlockedNumbers(blocked);
}

const blockedSince = (phoneNumber: string): string | null => {
  const at = readBlockedNumbers()[phoneNumber];
  return at && Date.now() - new Date(at).getTime() < BLOCK_SHOWN_HOURS * 3600_000 ? at : null;
};

// One run's access to the shared number pool, with what this server knows about numbers:
// blocked by Twilio's Fraud Guard = never now; codes from this site don't reach it (or it
// was texted by this site a moment ago, when that gap is set) = only if nothing else is free
function otpSessionFor(
  url: string,
  options: { shouldStop?: () => boolean; onWaiting?: (note: string | null) => void } = {}
): OtpSession {
  return createOtpSession(getOtpPool(), {
    site: siteKey(url),
    isBlocked: (n) => !!blockedSince(n),
    avoid: (n) => siteAvoidsNumber(url, n) || siteTextedRecently(url, n),
    ...options,
  });
}

// The daily no-submit check of one funnel (see quickCheck.ts): ~30 seconds, answered
// directly. Nothing is filled in or sent, so it can run any time - even during a test.
app.post("/quick-check", async (req, res) => {
  const url = typeof req.body?.url === "string" ? req.body.url : "";
  try {
    new URL(url);
  } catch {
    res.status(400).json({ error: "url must be a full http(s) address" });
    return;
  }
  try {
    res.json(await quickCheckFunnel(url));
  } catch (err) {
    logger.error(`quick check of ${url} failed: ${err}`);
    res.status(500).json({ error: String(err).slice(0, 300) });
  }
});

app.get("/sms-usage", (_req, res) => {
  const { dailyCap } = otpLimits();
  res.json({
    date: new Date().toISOString().slice(0, 10),
    // null = no daily limit
    limit: dailyCap > 0 ? dailyCap : null,
    numbers: getOtpPool().status().map((n) => ({ number: n.number, used: n.usedToday, blockedAt: blockedSince(n.number) })),
  });
});

const otpPoolStatus = () => {
  const { maxSends, windowMs, dailyCap } = otpLimits();
  return {
    numbers: getOtpPool().status().map((n) => ({ ...n, blockedAt: blockedSince(n.number) })),
    source: getOtpPool().source(),
    maxSends,
    windowMinutes: windowMs / 60_000,
    dailyCap: dailyCap > 0 ? dailyCap : null,
    // false = safe mode: tests stop before the contact details are sent
    liveSubmit: liveSubmitAllowed(),
  };
};

// Every test number with its sends in the current window and the time until it's free
app.get("/otp-pool", (_req, res) => {
  res.json(otpPoolStatus());
});

// Change the numbers: { numbers: ["+44..."] }, or { numbers: null } for .env.local's
app.put("/otp-pool", (req, res) => {
  try {
    const raw = req.body?.numbers;
    const numbers = raw === null ? null : parseNumbers(raw);
    if (numbers && numbers.length === 0) throw new Error("Enter at least one number, or go back to the ones in .env.local");
    getOtpPool().setNumbers(numbers);
    res.json(otpPoolStatus());
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// ---------------------------------------------------------------------------
// QA test mode routes. None of them ever return the secret, the API token,
// full phone numbers or codes. Errors are cleaned with redactSecret too.
// ---------------------------------------------------------------------------
const qaError = (res: express.Response, err: unknown, status = 502) =>
  res.status(status).json({ error: redactSecret(err instanceof Error ? err.message : String(err)) });

// Is test mode set up? Tester side (yes/no only) plus what Laravel reports
app.get("/qa/status", async (_req, res) => {
  const cfg = qaConfig();
  const tester = {
    secretSet: cfg.secretValid,
    emailDomainSet: !!cfg.emailDomain,
    emailDomainWrong: cfg.emailDomainWrong,
    apiHost: qaApiHost() || null,
    apiTokenSet: !!cfg.apiToken,
    inboxSet: !!cfg.inbox,
    liveBlockersCleared: cfg.liveBlockersCleared,
    liveSubmitAsked: liveSubmitAllowed(),
    // The only websites where a run may really submit (WBT_ALLOWED_SUBMIT_HOSTS)
    allowedSubmitHosts: allowedSubmitHosts(),
    // Where each entry comes from: tester/.env.local, or the website page's switch
    envAllowedSubmitHosts: envAllowedSubmitHosts(),
    submitSites: submitSites(),
    approvedHosts: approvedHosts(),
    // For the "Ready for real test?" checklist. Labels only, never the numbers themselves.
    otp: (() => {
      const pool = getOtpPool();
      const numbers = pool.numbers();
      const status = pool.status();
      return {
        labels: numbers.map((n) => numberLabel(n, numbers)),
        total: numbers.length,
        availableNow: status.filter((n) => n.cooldownMs === 0).length,
        // Every number has used up its daily allowance: waiting minutes won't help
        allCapped: status.length > 0 && status.every((n) => n.reason === "daily"),
      };
    })(),
    // How many expected tracking events each funnel type has (qa/expectedEvents.ts)
    expectedEvents: Object.fromEntries(Object.entries(EXPECTED_EVENTS).map(([type, list]) => [type, list.length])),
  };
  if (!cfg.apiUrl || !cfg.apiToken) {
    res.json({ tester, laravel: null, laravelError: "WBT_QA_API_URL / WBT_QA_API_TOKEN not set" });
    return;
  }
  try {
    res.json({ tester, laravel: await getQaStatus(), laravelError: null });
  } catch (err) {
    res.json({ tester, laravel: null, laravelError: redactSecret((err as Error).message) });
  }
});

// The emails Laravel captured for one test run: GET /qa/messages?run=<runId>
app.get("/qa/messages", async (req, res) => {
  const run = String(req.query.run ?? "");
  if (!/^[A-Za-z0-9]{1,40}$/.test(run)) {
    res.status(400).json({ error: "run must be a test run id" });
    return;
  }
  try {
    res.json({ run, messages: await getQaMessages(run) });
  } catch (err) {
    qaError(res, err);
  }
});

// Clear test data, step 1: what would be deleted, plus a token for step 2
app.post("/qa/test-data/preview", async (_req, res) => {
  try {
    res.json(await previewTestData());
  } catch (err) {
    qaError(res, err);
  }
});

// Clear test data, step 2: delete exactly what the preview showed. Laravel refuses
// if anything changed since the preview (the token no longer matches).
app.post("/qa/test-data/delete", async (req, res) => {
  const token = req.body?.token;
  if (typeof token !== "string" || !token) {
    res.status(400).json({ error: "Preview first: the token from the preview is needed" });
    return;
  }
  try {
    res.json(await deleteTestData(token));
  } catch (err) {
    qaError(res, err, 409);
  }
});

// "Allow test submits" switch for one website: { host, allowed, note? }
app.post("/qa/submit-site", (req, res) => {
  const host = String(req.body?.host ?? "").trim().toLowerCase();
  try {
    setSubmitSite(host, req.body?.allowed === true, typeof req.body?.note === "string" ? req.body.note.slice(0, 200) : undefined);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    return;
  }
  logger.info(`QA: test submits ${req.body?.allowed === true ? "allowed" : "no longer allowed"} on ${host}`);
  res.json({ host, allowedSubmitHosts: allowedSubmitHosts(), submitSites: submitSites() });
});

// Approve (or un-approve) one live site for watched test submits: { host, approved, note? }
app.post("/qa/approve", (req, res) => {
  const host = String(req.body?.host ?? "").trim().toLowerCase();
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) {
    res.status(400).json({ error: "host must be a site's host name, e.g. example.co.uk" });
    return;
  }
  const approved = req.body?.approved !== false;
  const note = typeof req.body?.note === "string" ? req.body.note.slice(0, 200) : undefined;
  setApprovedHost(host, approved, note);
  logger.info(`QA: ${host} ${approved ? "approved" : "no longer approved"} for watched live test submits`);
  res.json({ host, approved: isApprovedHost(host), approvedHosts: approvedHosts() });
});

// ---------------------------------------------------------------------------
// Whole-website design check (see siteCheck.ts): finds the pages, checks each one
// on mobile and desktop, never fills in or submits anything. One check per website
// at a time; the latest one per website is kept here (the app saves it).
// ---------------------------------------------------------------------------
interface SiteCheckJob {
  id: string;
  site: string;
  status: "running" | "done" | "failed";
  messages: string[];
  startedAt: string;
  finishedAt?: string;
  reportFile?: string;
  error?: string;
  cancelled?: boolean;
  /** Set by the app once it has saved the result */
  saved?: boolean;
}
const siteJobs = new Map<string, SiteCheckJob>(); // by site (host without www)
const siteOf = (url: string) => new URL(url).hostname.toLowerCase().replace(/^www\./, "");

// Start: { url, maxPages? }
app.post("/check-site", (req, res) => {
  let url: URL;
  try {
    url = new URL(String(req.body?.url ?? ""));
    if (!/^https?:$/.test(url.protocol)) throw new Error();
  } catch {
    res.status(400).json({ error: "url must be a website address (http or https)" });
    return;
  }
  const site = siteOf(url.href);
  const current = siteJobs.get(site);
  if (current?.status === "running") {
    res.status(409).json({ error: "This website's design is being checked already", job: current });
    return;
  }
  const maxPages = Math.max(1, Math.min(200, Number(req.body?.maxPages) || DEFAULT_MAX_PAGES));
  const job: SiteCheckJob = { id: `${new Date().toISOString().replace(/[:.]/g, "-")}-site`, site, status: "running", messages: [], startedAt: new Date().toISOString() };
  siteJobs.set(site, job);
  const screenshotDir = path.join(SCREENSHOT_ROOT, `site-${slugify(site)}-${job.id}`);
  (async () => {
    try {
      const result = await checkWholeSite(url.href, {
        maxPages,
        screenshotDir,
        onProgress: (m) => {
          job.messages.push(m);
          if (job.messages.length > 300) job.messages.splice(0, 100);
        },
        shouldStop: () => !!job.cancelled,
        oneAtATime: isCareful(CAREFUL_SITES_FILE, site),
      });
      mkdirSync(REPORT_DIR, { recursive: true });
      job.reportFile = `site-check-${job.id}.json`;
      writeFileSync(path.join(REPORT_DIR, job.reportFile), JSON.stringify(result, null, 2));
      job.status = "done";
    } catch (err) {
      job.status = "failed";
      job.error = String(err instanceof Error ? err.message : err).slice(0, 300);
      logger.error(`site check crashed for ${site}`, err);
    } finally {
      job.finishedAt = new Date().toISOString();
    }
  })();
  res.status(202).json({ job });
});

// How the latest check of a website is going: GET /check-site/status?site=example.co.uk
app.get("/check-site/status", (req, res) => {
  const site = String(req.query.site ?? "").toLowerCase().replace(/^www\./, "");
  const job = siteJobs.get(site);
  if (!job) {
    res.status(404).json({ error: "No design check of this website since the tester started" });
    return;
  }
  res.json({ job: { ...job, messages: job.messages.slice(-30) } });
});

// The app saved the result: { site }
app.post("/check-site/saved", (req, res) => {
  const job = siteJobs.get(String(req.body?.site ?? "").toLowerCase().replace(/^www\./, ""));
  if (job) job.saved = true;
  res.json({ ok: !!job });
});

// Stop: { site } - the page it is on is finished, nothing else is opened
app.post("/check-site/cancel", (req, res) => {
  const job = siteJobs.get(String(req.body?.site ?? "").toLowerCase().replace(/^www\./, ""));
  if (!job || job.status !== "running") {
    res.status(404).json({ error: "No design check running for this website" });
    return;
  }
  job.cancelled = true;
  res.json({ cancelled: true });
});

// ---------------------------------------------------------------------------
// Pricing and conditions check (see pricing.ts): one desktop walk per rule path and
// per disqualify case of the funnel's rules file, each following that path's answers.
// Prices are compared in code only. In safe mode a price shown after the submit can't
// be reached: that path is "not tested".
// ---------------------------------------------------------------------------
interface PricingJob {
  id: string;
  funnelKey: string;
  status: "running" | "done" | "failed";
  messages: string[];
  startedAt: string;
  finishedAt?: string;
  reportFile?: string;
  error?: string;
  cancelled?: boolean;
  saved?: boolean;
}
const pricingJobs = new Map<string, PricingJob>(); // by funnel URL (host + path)
const funnelKeyOf = (url: string) => {
  const u = new URL(url);
  return `${u.hostname.replace(/^www\./, "")}${u.pathname}`.toLowerCase().replace(/\/+$/, "");
};

// Which rules file a funnel uses: GET /pricing-rules?url=
app.get("/pricing-rules", (req, res) => {
  const found = rulesFor(String(req.query.url ?? ""));
  res.json(
    found
      ? { file: found.file, funnel: found.rules.funnel, paths: found.rules.paths.map((p) => p.name), disqualify: (found.rules.disqualify ?? []).map((p) => p.name) }
      : null
  );
});

// Start: { url (the funnel), startUrl?, entryHint?, name? }
app.post("/pricing-check", (req, res) => {
  let funnelUrl: string;
  try {
    funnelUrl = new URL(String(req.body?.url ?? "")).href;
  } catch {
    res.status(400).json({ error: "url must be the funnel's address" });
    return;
  }
  const found = rulesFor(funnelUrl);
  if (!found) {
    res.status(404).json({ error: "This funnel has no pricing rules yet (tester/pricing-rules/, see example.json)" });
    return;
  }
  const key = funnelKeyOf(funnelUrl);
  if (pricingJobs.get(key)?.status === "running") {
    res.status(409).json({ error: "A pricing check is running for this funnel already", job: pricingJobs.get(key) });
    return;
  }
  const startUrl = typeof req.body?.startUrl === "string" ? req.body.startUrl : funnelUrl;
  const entryHint = typeof req.body?.entryHint === "string" ? req.body.entryHint : undefined;
  const name = String(req.body?.name ?? found.rules.funnel).slice(0, 80);
  const job: PricingJob = { id: `${new Date().toISOString().replace(/[:.]/g, "-")}-pricing`, funnelKey: key, status: "running", messages: [], startedAt: new Date().toISOString() };
  pricingJobs.set(key, job);
  const cases = [
    ...found.rules.paths.map((p) => ({ rule: p, kind: "path" as const })),
    ...(found.rules.disqualify ?? []).map((p) => ({ rule: p, kind: "disqualify" as const })),
  ];
  (async () => {
    const rows: PathCheck[] = [];
    try {
      for (const [i, c] of cases.entries()) {
        if (job.cancelled) break;
        job.messages.push(`${i + 1} of ${cases.length}: ${c.rule.name} (${c.rule.answers.join(" → ")})`);
        const status = newViewportRunStatus();
        await oneTestPerSite(startUrl, (note) => job.messages.push(note), async () => {
          await runOneViewport(startUrl, `${name} pricing`, "desktop", status, entryHint, () => !!job.cancelled, false, Math.floor(Math.random() * 2 ** 31), c.rule.answers);
        });
        if (!status.reportFile) {
          rows.push({ name: c.rule.name, answers: c.rule.answers, kind: c.kind, verdict: "not tested", expected: "-", actual: status.error ?? "the walk didn't finish", notes: [] });
          continue;
        }
        const [report] = JSON.parse(readFileSync(path.join(REPORT_DIR, status.reportFile), "utf-8"));
        const row = checkPath(found.rules, c.rule, c.kind, {
          completed: !!report.completed,
          failure: report.failure ?? null,
          answers: report.diagnostics?.answerPath ?? [],
          steps: report.steps ?? [],
          answerSteps: report.answerSteps ?? [],
          allAnswers: report.allAnswers,
          deadEndAnswers: report.deadEndAnswers,
        });
        rows.push(row);
        job.messages.push(`${c.rule.name}: ${row.verdict.toUpperCase()}${row.notes.length ? ` - ${row.notes[0]}` : ""}`);
      }
      mkdirSync(REPORT_DIR, { recursive: true });
      job.reportFile = `pricing-check-${job.id}.json`;
      const summary = {
        funnel: found.rules.funnel,
        funnelUrl,
        rulesFile: found.file,
        startedAt: job.startedAt,
        finishedAt: new Date().toISOString(),
        stopped: !!job.cancelled,
        rows,
        status: rows.some((r) => r.verdict === "fail") ? "fail" : rows.every((r) => r.verdict === "pass") && rows.length > 0 ? "pass" : "not tested",
      };
      writeFileSync(path.join(REPORT_DIR, job.reportFile), JSON.stringify(summary, null, 2));
      job.status = "done";
    } catch (err) {
      job.status = "failed";
      job.error = String(err instanceof Error ? err.message : err).slice(0, 300);
      logger.error(`pricing check crashed for ${key}`, err);
    } finally {
      job.finishedAt = new Date().toISOString();
    }
  })();
  res.status(202).json({ job });
});

// GET /pricing-check/status?url=<funnel>
app.get("/pricing-check/status", (req, res) => {
  let key: string;
  try {
    key = funnelKeyOf(String(req.query.url ?? ""));
  } catch {
    res.status(400).json({ error: "url must be the funnel's address" });
    return;
  }
  const job = pricingJobs.get(key);
  if (!job) {
    res.status(404).json({ error: "No pricing check of this funnel since the tester started" });
    return;
  }
  res.json({ job: { ...job, messages: job.messages.slice(-30) } });
});

// The app saved the result: { url }
app.post("/pricing-check/saved", (req, res) => {
  try {
    const job = pricingJobs.get(funnelKeyOf(String(req.body?.url ?? "")));
    if (job) job.saved = true;
    res.json({ ok: !!job });
  } catch {
    res.status(400).json({ error: "url must be the funnel's address" });
  }
});

const batchStatuses = new Map<string, BatchStatus>();

interface BatchItemInput {
  url: string;
  name: string;
  entryHint?: string;
}

function parseBatchItems(items: unknown): BatchItemInput[] {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("Missing items (array of {url, name?, entryHint?})");
  }
  if (items.length > MAX_BATCH_SIZE) {
    throw new Error(`Too many sites in one batch (max ${MAX_BATCH_SIZE})`);
  }
  const parsed: BatchItemInput[] = [];
  for (const it of items as Array<{ url?: string; name?: string; entryHint?: string }>) {
    const url = it?.url;
    if (!url) throw new Error("Each item needs a url");
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      throw new Error(`Invalid url: ${url}`);
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error(`url must be http or https: ${url}`);
    }
    const entryHint = typeof it.entryHint === "string" && it.entryHint.trim() ? it.entryHint.trim().slice(0, 500) : undefined;
    parsed.push({ url, name: it.name || url, entryHint });
  }
  return parsed;
}

// One test at a time per website, across batches. Seen on Nicholson Heating: the
// Heat Pump and Boiler funnels were started 2 minutes apart, both walked the site
// at once, and the site stopped answering - every run after that timed out. A
// test of a site that's already being tested waits for that one to finish.
const siteRuns = new Map<string, Promise<void>>();
// ...and a breather between two tests of the same site, so a few in a row don't
// look like an attack to its firewall (seen on DDJ Heating: blocked after a day of
// back-to-back tests and landing page checks). How long: pacing.ts.
const CAREFUL_SITES_FILE = path.join(DATA_DIR, "careful-sites.json");
async function paceOf(url: string): Promise<Pace> {
  // Safe unless the guard would let this test really submit
  const safe = !liveSubmitAllowed() || !(await checkSubmitGuard(url).then((g) => g.ok, () => false));
  return paceFor({ safe, careful: isCareful(CAREFUL_SITES_FILE, siteKey(url)) });
}
const siteLastTestEnd = new Map<string, number>();
async function oneTestPerSite(url: string, onWait: (note: string) => void, run: (pace: Pace) => Promise<void>): Promise<void> {
  const key = siteKey(url);
  const before = siteRuns.get(key);
  let release!: () => void;
  const mine = new Promise<void>((resolve) => (release = resolve));
  const queued = (before ?? Promise.resolve()).then(() => mine);
  siteRuns.set(key, queued);
  try {
    if (before) {
      onWait("Waiting - another test of this website is running; this one starts when it finishes");
      await before;
    }
    const pace = await paceOf(url);
    const sinceLast = Date.now() - (siteLastTestEnd.get(key) ?? 0);
    if (sinceLast < pace.pauseSec * 1000) {
      const waitMs = pace.pauseSec * 1000 - sinceLast;
      onWait(`Waiting ${Math.ceil(waitMs / 1000)}s - this website was tested a moment ago, and back-to-back visits can trip its firewall`);
      await new Promise((r) => setTimeout(r, waitMs));
    }
    await run(pace);
  } finally {
    siteLastTestEnd.set(key, Date.now());
    release();
    if (siteRuns.get(key) === queued) siteRuns.delete(key);
  }
}

// A site whose firewall has blocked this computer isn't visited again for a while:
// every visit while blocked keeps the block going (and can make it longer)
const FIREWALL_COOLOFF_MIN = Number(process.env.FUNNEL_FIREWALL_COOLOFF_MIN || 30);
const siteFirewallBlock = new Map<string, { until: number; message: string }>();
function firewallBlockFor(url: string): string | null {
  const block = siteFirewallBlock.get(siteKey(url));
  if (!block || Date.now() > block.until) return null;
  const left = Math.ceil((block.until - Date.now()) / 60_000);
  return `${block.message} Not visiting it again for ${left} more min, so the block can lift.`;
}
function noteFirewallBlock(url: string, message: string | null | undefined): void {
  if (needsCare(message)) {
    try {
      markCareful(CAREFUL_SITES_FILE, siteKey(url));
    } catch (err) {
      logger.error("could not save that this website needs the careful pace", err);
    }
  }
  if (!message || !/^Blocked by the site's firewall/.test(message)) return;
  siteFirewallBlock.set(siteKey(url), { until: Date.now() + FIREWALL_COOLOFF_MIN * 60_000, message });
  logger.info(`${siteKey(url)}: its firewall blocked the tester - not visiting it for ${FIREWALL_COOLOFF_MIN} min`);
}

async function runOneViewport(
  url: string,
  name: string,
  viewport: "desktop" | "mobile",
  status: ViewportRunStatus,
  entryHint: string | undefined,
  shouldStop: () => boolean,
  testFinalActions: boolean,
  answerSeed: number,
  // The answers the other device picked, to take the same path
  followPath?: string[]
): Promise<string[] | undefined> {
  if (shouldStop()) {
    status.status = "failed";
    status.error = "Stopped by user";
    return;
  }
  const blocked = firewallBlockFor(url);
  if (blocked) {
    status.status = "failed";
    status.error = blocked;
    return;
  }
  status.status = "running";
  const timestamp = `${new Date().toISOString().replace(/[:.]/g, "-")}-${viewport}`;
  const screenshotDir = path.join(SCREENSHOT_ROOT, `${slugify(name)}-${timestamp}`);
  status.screenshotDir = screenshotDir;
  try {
    const otp = otpSessionFor(url, {
      shouldStop,
      onWaiting: (note) => {
        status.waitingForOtpCapacity = note !== null;
        if (note) logger.info(`${siteKey(url)} (${viewport}): ${note}`);
        status.messages.push(note ?? "OTP capacity is free again - continuing");
      },
    });
    // One walk per device, also when the SMS code doesn't arrive: these are live client
    // websites, and a second walk would submit the form again (one more lead)
    const result = await walkFunnel(url, {
      screenshotDir,
      viewport,
      otp,
      entryHint,
      shouldStop,
      testFinalActions,
      answerSeed,
      followPath,
      onProgress: (msg) => status.messages.push(msg),
      // Only with FUNNEL_SITE_NUMBER_GAP_MIN: wait out what's left of the gap
      beforeTexting: async (number) => {
        const ago = siteTextedAgoMs(url, number);
        const waitMs = SITE_NUMBER_GAP_MIN * 60_000 - ago;
        if (waitMs <= 0) return;
        status.messages.push(
          `Waiting ${Math.ceil(waitMs / 60_000)} min before sending the details - this site texted ${number} ${Math.floor(ago / 60_000)} min ago, and a second code that soon can be refused`
        );
        for (const until = Date.now() + waitMs; Date.now() < until && !shouldStop(); ) {
          await new Promise((r) => setTimeout(r, Math.min(5000, until - Date.now())));
        }
      },
    });
    recordSiteNumberOutcomes(url, result.otpOutcomes);
    noteFirewallBlock(url, result.failure);
    // The site's send-code request was refused by Twilio's Fraud Guard for this number: warn
    const refusedNumber = result.diagnostics.otpNumber;
    if (refusedNumber && result.apiCalls.some((c) => /temporarily blocked by twilio|has been temporarily blocked/i.test(c))) {
      recordBlockedNumber(refusedNumber);
    }
    Object.entries(result.otpOutcomes ?? {}).forEach(([n, outcome]) => outcome === "received" && clearBlockedNumber(n));

    mkdirSync(REPORT_DIR, { recursive: true });
    const reportFile = `${timestamp}.json`;
    // Saved with the test phone numbers as labels (the server already used the real ones above)
    writeFileSync(path.join(REPORT_DIR, reportFile), hideStripeSecrets(hideNumbers(JSON.stringify([{ name, ...result }], null, 2))));
    status.status = "completed";
    status.reportFile = reportFile;
    status.completed = result.completed;
    return result.diagnostics.answerPath;
  } catch (err) {
    status.status = "failed";
    status.error = `Walk crashed: ${err}`;
    noteFirewallBlock(url, status.error);
    logger.error(`walk crashed (batch item, ${viewport}) for ${url}`, err);
  }
}

app.post("/run-batch", (req, res) => {
  let parsedItems: BatchItemInput[];
  let viewports: Viewport[];
  try {
    parsedItems = parseBatchItems(req.body?.items);
    viewports = parseViewports(req.body?.viewports);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
    return;
  }
  // false = finish each walk as soon as the form is submitted (see walkFunnel)
  const testFinalActions = req.body?.testFinalActions !== false;

  // Every number is blocked by Twilio or has reached its daily cap: don't start, as
  // waiting wouldn't help for hours. Numbers at the 10-minute limit don't stop a test -
  // it waits for them. (In safe mode no codes are asked for, so nothing to check.)
  const pool = getOtpPool().status();
  if (liveSubmitAllowed() && pool.length > 0 && pool.every((n) => blockedSince(n.number) || n.reason === "daily")) {
    const freeAt = pool
      .map((n) => blockedSince(n.number))
      .filter((at): at is string => !!at)
      .map((at) => new Date(at).getTime() + BLOCK_SHOWN_HOURS * 3600_000)
      .sort((a, b) => a - b)[0];
    const when = freeAt
      ? ` The first one is tried again at ${new Date(freeAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}.`
      : " They are free again tomorrow.";
    res.status(429).json({
      error: `No test phone number can receive SMS codes right now (blocked by Twilio or today's limit reached), so tests are paused.${when}`,
    });
    return;
  }

  const batchId = `${new Date().toISOString().replace(/[:.]/g, "-")}-batch`;
  const batch: BatchStatus = {
    items: parsedItems.map((it) => ({
      url: it.url,
      name: it.name,
      entryHint: it.entryHint,
      runs: Object.fromEntries(viewports.map((v) => [v, newViewportRunStatus()])),
    })),
    currentIndex: -1,
    done: false,
  };
  batchStatuses.set(batchId, batch);

  // One site after another, so they all use the same test number until it reaches its
  // limit. (Batches started at the same time still get different numbers: a number is
  // reserved for one run at a time, so no run can read another run's code.)
  (async () => {
    for (let i = 0; i < batch.items.length; i++) {
      batch.currentIndex = i;
      const item = batch.items[i];
      // Shared by both devices, so they pick the same answers
      const answerSeed = Math.floor(Math.random() * 2 ** 31);
      const runDevice = (viewport: Viewport, followPath?: string[]) =>
        runOneViewport(item.url, item.name, viewport, item.runs[viewport]!, item.entryHint, () => !!batch.cancelled, testFinalActions, answerSeed, followPath);
      await oneTestPerSite(
        item.url,
        (note) => {
          logger.info(`${siteKey(item.url)}: ${note}`);
          viewports.forEach((v) => item.runs[v]!.messages.push(note));
        },
        async (pace) => {
          if (pace.together && viewports.length === 2) {
            await Promise.all(viewports.map((v) => runDevice(v)));
            return;
          }
          let answers: string[] | undefined;
          for (const viewport of viewports) answers = (await runDevice(viewport, answers)) ?? answers;
        }
      );
    }
    batch.currentIndex = batch.items.length;
    batch.done = true;
  })();

  res.status(202).json({ batchId });
});

// Stop a funnel test batch: the walk running now ends at its next step (or next
// results-page button), and queued viewports never start. Anything already
// submitted stays submitted.
app.post("/batch/:batchId/cancel", (req, res) => {
  const batch = batchStatuses.get(req.params.batchId);
  if (!batch) {
    res.status(404).json({ error: "Unknown batchId" });
    return;
  }
  batch.cancelled = true;
  for (const item of batch.items) {
    for (const run of Object.values(item.runs)) {
      if (run && run.status === "queued") {
        run.status = "failed";
        run.error = "Stopped by user";
      }
    }
  }
  logger.info(`batch ${req.params.batchId} cancelled`);
  res.json({ cancelled: true });
});

app.get("/batch/:batchId/status", (req, res) => {
  const batch = batchStatuses.get(req.params.batchId);
  if (!batch) {
    res.status(404).json({ error: "Unknown batchId" });
    return;
  }
  for (const item of batch.items) {
    for (const run of Object.values(item.runs)) {
      if (run && run.status === "running" && run.screenshotDir) {
        run.latestScreenshot = newestScreenshotIn(run.screenshotDir) ?? run.latestScreenshot;
      }
    }
  }
  res.json(batch);
});

interface UiCheckViewportStatus {
  status: "queued" | "running" | "completed" | "failed";
  messages: string[];
  screenshot?: string;
  uiIssues?: string[];
  ctaCheck?: CtaCheckResult | null;
  quoteButtons?: QuoteButtonResult[];
  // UK spelling / grammar mistakes in the page text (desktop only; null on mobile)
  grammarIssues?: GrammarIssue[] | null;
  // The page whose quote buttons were checked: the homepage, or a service page
  landingUrl?: string;
  // A service page checked as well as the homepage
  alsoCheckedUrl?: string | null;
  error?: string;
}

function newUiCheckViewportStatus(): UiCheckViewportStatus {
  return { status: "queued", messages: [] };
}

interface UiCheckItemStatus {
  url: string;
  name: string;
  // The funnel being tested - its service page is checked when the homepage has no quote buttons
  entryHint?: string;
  desktop: UiCheckViewportStatus;
  mobile: UiCheckViewportStatus;
}

interface UiCheckBatchStatus {
  items: UiCheckItemStatus[];
  currentIndex: number;
  done: boolean;
  cancelled?: boolean;
}

const uiCheckBatches = new Map<string, UiCheckBatchStatus>();

async function runOneUiCheck(
  url: string,
  name: string,
  viewport: "desktop" | "mobile",
  status: UiCheckViewportStatus,
  shouldStop: () => boolean = () => false,
  entryHint?: string
): Promise<void> {
  if (shouldStop()) {
    status.status = "failed";
    status.error = "Stopped by user";
    return;
  }
  const blocked = firewallBlockFor(url);
  if (blocked) {
    status.status = "failed";
    status.error = blocked;
    return;
  }
  status.status = "running";
  const timestamp = `${new Date().toISOString().replace(/[:.]/g, "-")}-${viewport}`;
  const screenshotDir = path.join(SCREENSHOT_ROOT, `ui-check-${slugify(name)}-${timestamp}`);
  try {
    const result = await checkPageUi(url, viewport, screenshotDir, (msg) => status.messages.push(msg), shouldStop, entryHint);
    status.status = "completed";
    status.screenshot = result.screenshot;
    status.uiIssues = result.uiIssues;
    status.ctaCheck = result.ctaCheck;
    status.quoteButtons = result.quoteButtons;
    status.grammarIssues = result.grammarIssues;
    status.landingUrl = result.landingUrl;
    status.alsoCheckedUrl = result.alsoCheckedUrl;
  } catch (err) {
    status.status = "failed";
    // A site that can't be opened (expired SSL, unreachable, too slow) is the
    // answer itself, not a crash of the checker
    const message = err instanceof Error ? err.message : String(err);
    status.error = /^(Site (security certificate problem|not reachable|too slow)|Blocked by the site's firewall)/.test(message) ? message : `Check crashed: ${err}`;
    noteFirewallBlock(url, message);
    logger.error(`UI check crashed (${viewport}) for ${url}`, err);
  }
}

// Loads exactly the URL given (no funnel-walking, no form filling) and asks
// the vision model whether buttons/links on that one page look clickable -
// takes seconds per viewport instead of the minutes a full walkFunnel()
// takes, for when someone only wants a fast visual clickability check.
app.post("/check-ui-batch", (req, res) => {
  let parsedItems: BatchItemInput[];
  try {
    parsedItems = parseBatchItems(req.body?.items);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
    return;
  }

  const batchId = `${new Date().toISOString().replace(/[:.]/g, "-")}-ui-batch`;
  const batch: UiCheckBatchStatus = {
    items: parsedItems.map((it) => ({
      url: it.url,
      name: it.name,
      entryHint: it.entryHint,
      desktop: newUiCheckViewportStatus(),
      mobile: newUiCheckViewportStatus(),
    })),
    currentIndex: -1,
    done: false,
  };
  uiCheckBatches.set(batchId, batch);

  (async () => {
    for (let i = 0; i < batch.items.length; i++) {
      batch.currentIndex = i;
      const item = batch.items[i];
      const stopped = () => !!batch.cancelled;
      await runOneUiCheck(item.url, item.name, "desktop", item.desktop, stopped, item.entryHint);
      await runOneUiCheck(item.url, item.name, "mobile", item.mobile, stopped, item.entryHint);
    }
    batch.currentIndex = batch.items.length;
    batch.done = true;
  })();

  res.status(202).json({ batchId });
});

app.post("/check-ui-batch/:batchId/cancel", (req, res) => {
  const batch = uiCheckBatches.get(req.params.batchId);
  if (!batch) {
    res.status(404).json({ error: "Unknown batchId" });
    return;
  }
  batch.cancelled = true;
  for (const item of batch.items) {
    for (const run of [item.desktop, item.mobile]) {
      if (run.status === "queued") {
        run.status = "failed";
        run.error = "Stopped by user";
      }
    }
  }
  logger.info(`UI check batch ${req.params.batchId} cancelled`);
  res.json({ cancelled: true });
});

app.get("/check-ui-batch/:batchId/status", (req, res) => {
  const batch = uiCheckBatches.get(req.params.batchId);
  if (!batch) {
    res.status(404).json({ error: "Unknown batchId" });
    return;
  }
  res.json(batch);
});

app.listen(PORT, () => {
  const twilioNumberCount = getOtpPool().numbers().length;
  logger.info(`funnel-tester-backend listening on port ${PORT}`, {
    openaiConfigured: !!process.env.OPENAI_API_KEY,
    twilioConfigured: !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && twilioNumberCount),
    twilioNumberCount,
    allowedOrigins: ALLOWED_ORIGINS,
    apiKeyRequired: !!API_KEY,
    liveSubmit: liveSubmitAllowed(),
  });
});

// Surfaces a crash the app itself never gets a chance to log otherwise -
// e.g. a rejected promise from code that isn't awaited anywhere (walkFunnel
// runs detached from its request handler by design, so a bug outside its own
// try/catch would otherwise disappear silently instead of showing up here).
process.on("unhandledRejection", (reason) => {
  logger.error("Unhandled promise rejection", reason);
});
process.on("uncaughtException", (err) => {
  logger.error("Uncaught exception", err);
});
