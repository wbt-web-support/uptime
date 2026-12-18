/**
 * How fast one website may be tested. A safe-mode test sends nothing, so it needs less
 * care than a real submit: both devices at once, and a short pause before the next test.
 * A website that blocked the tester or stopped answering gets the careful pace for a week.
 */
import { readFileSync, writeFileSync } from "node:fs";

export const CAREFUL_PAUSE_SEC = 90;
export const SAFE_PAUSE_SEC = 15;
const CAREFUL_DAYS = 7;

export interface Pace {
  /** Mobile and desktop at the same time */
  together: boolean;
  /** Seconds between two tests of the same website */
  pauseSec: number;
}

/** FUNNEL_PARALLEL_DEVICES and FUNNEL_SITE_PAUSE_SEC in .env.local win over the defaults. */
export function paceFor(opts: { safe: boolean; careful: boolean }, env: Record<string, string | undefined> = process.env): Pace {
  const quick = opts.safe && !opts.careful;
  const own = env.FUNNEL_SITE_PAUSE_SEC?.trim();
  return {
    together: env.FUNNEL_PARALLEL_DEVICES === "true" || (env.FUNNEL_PARALLEL_DEVICES !== "false" && quick),
    pauseSec: own && Number.isFinite(Number(own)) ? Number(own) : quick ? SAFE_PAUSE_SEC : CAREFUL_PAUSE_SEC,
  };
}

/** Did this result say the website refused or couldn't take the visits? */
export const needsCare = (failure: string | null | undefined): boolean => /^(Blocked by the site's firewall|Site not reachable)|Site not reachable:/.test(failure ?? "");

const read = (file: string): Record<string, string> => {
  try {
    return JSON.parse(readFileSync(file, "utf-8")) ?? {};
  } catch {
    return {};
  }
};

export function isCareful(file: string, site: string, now = Date.now()): boolean {
  const at = Date.parse(read(file)[site] ?? "");
  return Number.isFinite(at) && now - at < CAREFUL_DAYS * 86_400_000;
}

export function markCareful(file: string, site: string, now = Date.now()): void {
  writeFileSync(file, JSON.stringify({ ...read(file), [site]: new Date(now).toISOString() }, null, 2));
}
