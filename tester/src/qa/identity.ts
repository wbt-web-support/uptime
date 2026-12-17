/**
 * The secret test identity of one QA run, and hiding the secret everywhere.
 *
 * The test email is  qa+<SECRET>-<RUNID>@<domain>. Each run gets its own run id, so
 * Laravel's copies of that run's emails can be found, and duplicates are easy to spot.
 *
 * The secret is never shown:
 *  - The AI model only ever sees the ordinary placeholder email (qa@webuildtrades.com):
 *    everything sent to it has the real address swapped back to the placeholder.
 *    The real address is typed in only at the moment a field is filled.
 *  - Logs, progress messages and the saved report have the secret replaced by •••.
 *  - Screenshots mask email boxes and hide the address in the page text.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { qaConfig } from "./config";

export interface QaIdentity {
  runId: string;
  /** The real test email (contains the secret) */
  email: string;
  /** What the AI sees and plans with instead */
  placeholderEmail: string;
  secret: string;
}

const store = new AsyncLocalStorage<QaIdentity | null>();

/** Runs fn with this identity active (null = an ordinary safe-mode run). */
export function runWithIdentity<T>(identity: QaIdentity | null, fn: () => Promise<T>): Promise<T> {
  return store.run(identity, fn);
}

/** The identity of the run this code is part of, or null. */
export function currentIdentity(): QaIdentity | null {
  return store.getStore() ?? null;
}

/** 10 lowercase letters and numbers. */
export function newRunId(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  return Array.from(randomBytes(10), (b) => chars[b % chars.length]).join("");
}

/** The identity for a new run, or null when the secret or domain isn't set up. */
export function makeIdentity(runId: string, placeholderEmail: string): QaIdentity | null {
  const cfg = qaConfig();
  if (!cfg.secretValid || !cfg.emailDomain) return null;
  return { runId, email: `qa+${cfg.secret}-${runId}@${cfg.emailDomain}`, placeholderEmail, secret: cfg.secret };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Replaces the configured secret with ••• (works whether or not a run is active). */
export function redactSecret(text: string): string {
  const secret = qaConfig().secret;
  if (!text || secret.length < 6) return text;
  return text.replace(new RegExp(escapeRe(secret), "gi"), "•••");
}

/** For text sent to the AI: the real test email becomes the placeholder, then the secret is hidden. */
export function redactForAi(text: string, identity: QaIdentity): string {
  const real = new RegExp(escapeRe(identity.email), "gi");
  const encoded = new RegExp(escapeRe(encodeURIComponent(identity.email)), "gi");
  return redactSecret(text.replace(real, identity.placeholderEmail).replace(encoded, identity.placeholderEmail));
}

/** The value to type: the placeholder email becomes the real test email. */
export function realFillValue(value: string, identity: QaIdentity | null): string {
  if (!identity || !value) return value;
  return value.replace(new RegExp(escapeRe(identity.placeholderEmail), "gi"), identity.email);
}

/** A copy of any JSON-able value with the secret replaced everywhere. */
export function deepRedact<T>(value: T): T {
  const secret = qaConfig().secret;
  if (secret.length < 6) return value;
  return JSON.parse(redactSecret(JSON.stringify(value)));
}

// More things to hide in console output (the server adds the test phone numbers)
const consoleFilters: ((text: string) => string)[] = [];
export function addConsoleFilter(filter: (text: string) => string): void {
  consoleFilters.push(filter);
}
const cleanForConsole = (text: string) => consoleFilters.reduce((t, f) => f(t), redactSecret(text));

/** Hides the secret in everything this process prints (console.* and the logger). */
let consolePatched = false;
export function installConsoleRedaction(): void {
  if (consolePatched) return;
  consolePatched = true;
  for (const level of ["log", "info", "warn", "error"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) =>
      original(
        ...args.map((arg) => {
          if (typeof arg === "string") return cleanForConsole(arg);
          if (arg && typeof arg === "object") {
            try {
              return JSON.parse(cleanForConsole(JSON.stringify(arg)));
            } catch {
              return arg;
            }
          }
          return arg;
        })
      );
  }
}

/** Does this request carry the run's contact details (test email or test phone)? */
export function carriesIdentity(url: string, body: string | null, identity: QaIdentity, phone: string | null): boolean {
  const text = `${url}\n${body ?? ""}`;
  let decoded = text;
  try {
    decoded = decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    // keep the raw text
  }
  const lower = `${text}\n${decoded}`.toLowerCase();
  if (lower.includes(identity.secret.toLowerCase())) return true;
  const tail = (phone ?? "").replace(/\D/g, "").slice(-9);
  return tail.length === 9 && lower.replace(/\D/g, "").includes(tail);
}
