/**
 * The pool of test phone numbers, shared by every website and every device.
 *
 * Twilio Verify accepts at most 5 code sends per phone number in 10 minutes. Every
 * send (first sends, resends and refused ones) is saved here with its time, so the
 * limit also holds across restarts. One number is used for every site until it
 * reaches the limit; then the next number takes over. When every number is at its
 * limit, a test waits for the oldest send to leave the window instead of failing.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { logger } from "./logger";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// Read when used, not when this file loads: .env.local is loaded after the imports
function envNumber(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
export const otpLimits = () => ({
  maxSends: envNumber("WBT_OTP_MAX_SENDS", 5),
  windowMs: envNumber("WBT_OTP_WINDOW_MINUTES", 10) * MINUTE,
  // 0 = no daily cap. FUNNEL_OTP_DAILY_LIMIT is the older name for the same setting.
  dailyCap: envNumber("WBT_OTP_DAILY_CAP", envNumber("FUNNEL_OTP_DAILY_LIMIT", 0)),
});
// How long a number rests after Twilio itself refused it (error 60203 / rate limit)
const COOLDOWN_MS = 10 * MINUTE;

const PHONE_FORMAT = /^\+[1-9]\d{7,14}$/;
const splitList = (raw: string | undefined) => (raw ?? "").split(",").map((n) => n.trim()).filter(Boolean);

/** Cleans and checks a list typed in the dashboard; throws with a readable message. */
export function parseNumbers(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new Error("numbers must be a list of phone numbers");
  const cleaned = raw.map((n) => String(n).replace(/[\s()-]/g, "")).filter(Boolean);
  const bad = cleaned.find((n) => !PHONE_FORMAT.test(n));
  if (bad) throw new Error(`"${bad}" is not a full phone number - use the international format, e.g. +447700900123`);
  if (cleaned.length > 50) throw new Error("At most 50 numbers");
  return [...new Set(cleaned)];
}

interface StoredPool {
  // Numbers edited in the dashboard; null = use the ones from .env.local
  numbers: string[] | null;
  // The number in use now
  current: string | null;
  sends: { number: string; at: number; site: string }[];
  // number -> time (ms) its Twilio cooldown ends
  cooldowns: Record<string, number>;
}

export interface PoolNumberStatus {
  number: string;
  current: boolean;
  inUse: boolean;
  used: number;
  limit: number;
  usedToday: number;
  // 0 = can be sent a code now
  cooldownMs: number;
  reason: "limit" | "twilio" | "daily" | null;
}

/** No number can be used, and waiting a few minutes would not change that. */
export class OtpCapacityError extends Error {}

export interface ChooseOptions {
  // Tried first, if it is free (the number a walk already holds)
  prefer?: string;
  // Only this number will do (its phone box is locked on the page)
  only?: string;
  exclude?: string[];
  // Numbers leased by this holder count as free for it
  holder?: object;
  // Never use now (e.g. blocked by Twilio's Fraud Guard for hours)
  isBlocked?: (number: string) => boolean;
  // Use only when nothing better will come free (this site's codes don't reach it)
  avoid?: (number: string) => boolean;
}

type Choice = { number: string } | { waitMs: number } | { impossible: string };

export class OtpPool {
  private state: StoredPool;
  private leases = new Map<string, object>();

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now
  ) {
    this.state = { numbers: null, current: null, sends: [], cooldowns: {} };
    try {
      const saved = JSON.parse(readFileSync(file, "utf-8"));
      this.state = {
        numbers: Array.isArray(saved.numbers) ? saved.numbers : null,
        current: typeof saved.current === "string" ? saved.current : null,
        sends: Array.isArray(saved.sends) ? saved.sends : [],
        cooldowns: saved.cooldowns && typeof saved.cooldowns === "object" ? saved.cooldowns : {},
      };
    } catch (err) {
      // No file yet is normal. An unreadable one is not: say so, as its counts are lost
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") logger.error("could not read the OTP number store", err);
    }
  }

  private save() {
    const t = this.now();
    this.state.sends = this.state.sends.filter((s) => t - s.at < 2 * DAY);
    const json = JSON.stringify(this.state, null, 2);
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      // Written to a second file first, so a crash can't leave half a store behind
      writeFileSync(`${this.file}.tmp`, json);
      renameSync(`${this.file}.tmp`, this.file);
    } catch (err) {
      logger.error("could not save the OTP number store", err);
    }
  }

  /** The numbers in use: edited in the dashboard, else WBT_OTP_NUMBERS, else TWILIO_PHONE_NUMBERS. */
  numbers(): string[] {
    const paused = splitList(process.env.FUNNEL_PAUSED_NUMBERS);
    const fromEnv = splitList(process.env.WBT_OTP_NUMBERS || process.env.TWILIO_PHONE_NUMBERS);
    return [...new Set(this.state.numbers ?? fromEnv)].filter((n) => !paused.includes(n));
  }

  source(): "dashboard" | "env" {
    return this.state.numbers ? "dashboard" : "env";
  }

  /** null goes back to the numbers in .env.local. Send history is kept either way. */
  setNumbers(numbers: string[] | null) {
    this.state.numbers = numbers;
    this.save();
  }

  private sendTimes(number: string, withinMs: number): number[] {
    const t = this.now();
    return this.state.sends.filter((s) => s.number === number && t - s.at < withinMs).map((s) => s.at).sort((a, b) => a - b);
  }

  private sentToday(number: string): number {
    const today = new Date(this.now()).toISOString().slice(0, 10);
    return this.state.sends.filter((s) => s.number === number && new Date(s.at).toISOString().slice(0, 10) === today).length;
  }

  /** How long until this number can be sent a code (0 = now), and what it waits for. */
  private capacity(number: string): { waitMs: number; reason: PoolNumberStatus["reason"] } {
    const { maxSends, windowMs, dailyCap } = otpLimits();
    if (dailyCap > 0 && this.sentToday(number) >= dailyCap) {
      const midnight = new Date(this.now());
      midnight.setUTCHours(24, 0, 0, 0);
      return { waitMs: midnight.getTime() - this.now(), reason: "daily" };
    }
    const times = this.sendTimes(number, windowMs);
    // A slot frees when enough of the oldest sends have left the window
    const limitWait = times.length >= maxSends ? times[times.length - maxSends] + windowMs - this.now() : 0;
    const twilioWait = Math.max(0, (this.state.cooldowns[number] ?? 0) - this.now());
    if (limitWait <= 0 && twilioWait <= 0) return { waitMs: 0, reason: null };
    return twilioWait >= limitWait ? { waitMs: twilioWait, reason: "twilio" } : { waitMs: limitWait, reason: "limit" };
  }

  status(): PoolNumberStatus[] {
    const { maxSends, windowMs } = otpLimits();
    const numbers = this.numbers();
    const current = numbers.includes(this.state.current ?? "") ? this.state.current : numbers[0];
    return numbers.map((number) => {
      const { waitMs, reason } = this.capacity(number);
      return {
        number,
        current: number === current,
        inUse: this.leases.has(number),
        used: this.sendTimes(number, windowMs).length,
        limit: maxSends,
        usedToday: this.sentToday(number),
        cooldownMs: waitMs,
        reason,
      };
    });
  }

  /** The numbers in the order they are tried: the current one first, then the next ones. */
  private ring(options: ChooseOptions): string[] {
    const numbers = this.numbers();
    if (options.only) return numbers.includes(options.only) ? [options.only] : [];
    const start = Math.max(0, numbers.indexOf(this.state.current ?? ""));
    const inOrder = [...numbers.slice(start), ...numbers.slice(0, start)];
    const preferred = options.prefer && inOrder.includes(options.prefer) ? [options.prefer] : [];
    return [...new Set([...preferred, ...inOrder])].filter((n) => !options.exclude?.includes(n));
  }

  choose(options: ChooseOptions = {}): Choice {
    const ring = this.ring(options);
    if (ring.length === 0) return { impossible: "no other test phone number is set up" };
    const waits: number[] = [];
    let avoided: string | null = null;
    // Where "the current number" moves to: past numbers that are used up, but not past
    // one that is only busy or unsuitable for this one site
    let mayMoveCurrent = !options.prefer && !options.only && !options.exclude?.length;
    for (const number of ring) {
      if (options.isBlocked?.(number)) continue;
      const { waitMs, reason } = this.capacity(number);
      if (waitMs > 0) {
        if (reason !== "daily") waits.push(waitMs);
        continue;
      }
      const lease = this.leases.get(number);
      if (lease && lease !== options.holder) {
        waits.push(2000);
        mayMoveCurrent = false;
        continue;
      }
      if (options.avoid?.(number)) {
        avoided ??= number;
        mayMoveCurrent = false;
        continue;
      }
      if (mayMoveCurrent && this.state.current !== number) {
        if (this.state.current) logger.info(`OTP pool: switching from ${this.state.current} to ${number}`);
        this.state.current = number;
        this.save();
      }
      return { number };
    }
    if (waits.length > 0) return { waitMs: Math.min(...waits) };
    if (avoided) return { number: avoided };
    return { impossible: "every test phone number is blocked by Twilio or has reached its daily cap" };
  }

  lease(number: string, holder: object) {
    this.leases.set(number, holder);
  }

  release(holder: object) {
    for (const [number, owner] of this.leases) if (owner === holder) this.leases.delete(number);
  }

  /** Count one code send. Called for every request, whether it worked or not. */
  recordSend(number: string, site: string) {
    this.state.sends.push({ number, at: this.now(), site });
    this.save();
    const { maxSends, windowMs } = otpLimits();
    logger.info(`OTP pool: code send to ${number} for ${site} (${this.sendTimes(number, windowMs).length}/${maxSends} in ${windowMs / MINUTE} min)`);
  }

  /** Twilio refused this number (60203 or a rate limit): rest it for 10 minutes. */
  coolDown(number: string, why: string) {
    this.state.cooldowns[number] = this.now() + COOLDOWN_MS;
    this.save();
    logger.warn(`OTP pool: ${number} cools down for ${COOLDOWN_MS / MINUTE} min (${why})`);
  }
}

/** One walk's access to the pool. */
export interface OtpSession {
  /** The number to plan with; undefined when no number is set up. */
  number(): string | undefined;
  /**
   * Reserve a number that can be sent a code now, waiting for capacity if needed.
   * Throws OtpCapacityError when waiting can't help or the walk is stopped.
   */
  acquire(options?: Pick<ChooseOptions, "only" | "exclude">): Promise<string | undefined>;
  /** Same, but gives up (undefined) instead of waiting. */
  tryAcquire(options?: Pick<ChooseOptions, "exclude">): string | undefined;
  recordSend(number: string): void;
  rateLimited(number: string, why: string): void;
  /** True when a send to this number was already counted in this walk. */
  sendCount(number: string): number;
  release(): void;
}

export function createOtpSession(
  pool: OtpPool,
  options: {
    site: string;
    isBlocked?: (number: string) => boolean;
    avoid?: (number: string) => boolean;
    shouldStop?: () => boolean;
    // Called with a message when a wait starts, and with null when it ends
    onWaiting?: (message: string | null) => void;
  }
): OtpSession {
  const holder = {};
  let held: string | undefined;
  const sends = new Map<string, number>();
  const base = { holder, isBlocked: options.isBlocked, avoid: options.avoid };
  const take = (number: string) => {
    pool.lease(number, holder);
    held = number;
    return number;
  };

  return {
    number() {
      if (held) return held;
      const choice = pool.choose(base);
      return "number" in choice ? choice.number : (pool.status().find((n) => n.current)?.number ?? pool.numbers()[0]);
    },
    async acquire(extra = {}) {
      if (pool.numbers().length === 0) return undefined;
      let announced = false;
      try {
        for (;;) {
          if (options.shouldStop?.()) throw new OtpCapacityError("Stopped by user");
          const choice = pool.choose({ ...base, prefer: held, ...extra });
          if ("number" in choice) return take(choice.number);
          if ("impossible" in choice) throw new OtpCapacityError(choice.impossible);
          if (!announced) {
            announced = true;
            const left = choice.waitMs >= MINUTE ? `${Math.ceil(choice.waitMs / MINUTE)} min` : `${Math.ceil(choice.waitMs / 1000)}s`;
            options.onWaiting?.(`Waiting for OTP capacity - every test number has reached its limit; the next one is free in about ${left}`);
          }
          await new Promise((r) => setTimeout(r, Math.min(2000, Math.max(100, choice.waitMs))));
        }
      } finally {
        if (announced) options.onWaiting?.(null);
      }
    },
    tryAcquire(extra = {}) {
      const choice = pool.choose({ ...base, ...extra });
      return "number" in choice ? take(choice.number) : undefined;
    },
    recordSend(number) {
      sends.set(number, (sends.get(number) ?? 0) + 1);
      pool.recordSend(number, options.site);
    },
    rateLimited(number, why) {
      pool.coolDown(number, why);
    },
    sendCount: (number) => sends.get(number) ?? 0,
    release() {
      pool.release(holder);
      held = undefined;
    },
  };
}

let sharedPool: OtpPool | null = null;
/** The one pool every run shares. Created on first use, once .env.local is loaded. */
export function getOtpPool(): OtpPool {
  sharedPool ??= new OtpPool(path.join(process.env.DATA_DIR ?? path.join(__dirname, ".."), "otp-pool.json"));
  return sharedPool;
}
