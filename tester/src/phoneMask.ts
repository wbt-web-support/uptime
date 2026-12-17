/**
 * Hides the test phone numbers (the OTP pool) everywhere people or the AI can see them.
 *
 *  - People see a short label instead: "Number 1 (…9700)". The index tells two numbers
 *    apart even when they end in the same digits. Used in logs, live progress, saved
 *    reports and the dashboard.
 *  - The AI sees a stand-in number from Ofcom's range for TV and films (07700 900xxx,
 *    never a real phone): Number 1 is 07700 900001, Number 2 is 07700 900002, and so on.
 *    Its answer has the stand-ins put back to the real numbers before the walker reads
 *    it, so everything else in the walker (typing, safe mode checks) works on the real
 *    number as before.
 *
 * Only the pool numbers are hidden; other phone numbers on a page (a company's own
 * number) are left alone.
 */
import { getOtpPool } from "./otpPool";

const digitsOf = (s: string) => s.replace(/\D/g, "");
// The part that is the same in +44 7700 900001, 447700900001 and 07700 900001
const core = (s: string) => digitsOf(s).slice(-9);

// A run of digits that could be a phone number: optional +, then digits with spaces,
// dashes or brackets in between
const PHONE_LIKE = /\+?\(?\d[\d\s\-()]{7,18}\d/g;

function poolNumbers(): string[] {
  try {
    return getOtpPool().numbers();
  } catch {
    return [];
  }
}

/** "Number 2 (…9700)", or "…9700" for a number that isn't in the pool (any more). */
export function numberLabel(number: string, numbers: string[] = poolNumbers()): string {
  const i = numbers.findIndex((n) => core(n) === core(number));
  const tail = digitsOf(number).slice(-4);
  return i >= 0 ? `Number ${i + 1} (…${tail})` : `…${tail}`;
}

// Replaces every phone-like run whose last 9 digits are in `from` with `to(index, original)`
function replaceNumbers(text: string, from: string[], to: (index: number, original: string) => string): string {
  if (!text || from.length === 0) return text;
  const cores = from.map(core);
  return text.replace(PHONE_LIKE, (match) => {
    const digits = digitsOf(match);
    if (digits.length < 9 || digits.length > 13) return match;
    const i = cores.indexOf(digits.slice(-9));
    return i >= 0 ? to(i, match) : match;
  });
}

/** Text with every test phone number replaced by its label. */
export function hideNumbers(text: string): string {
  const numbers = poolNumbers();
  return replaceNumbers(text, numbers, (i) => numberLabel(numbers[i], numbers));
}

/** Any JSON-able value with every test phone number replaced by its label. */
export function hideNumbersDeep<T>(value: T): T {
  if (poolNumbers().length === 0) return value;
  return JSON.parse(hideNumbers(JSON.stringify(value)));
}

// The stand-in for pool number i: +447700900001, +447700900002, ...
const standIn = (i: number) => `+447700900${String(i + 1).padStart(3, "0")}`;

// Same style as the original: national "07..." stays national, otherwise international
function sameStyle(original: string, e164: string): string {
  const national = `0${e164.replace(/^\+44/, "")}`;
  return /^\s*0/.test(original) ? national : e164;
}

/** For text sent to the AI: every test phone number becomes its stand-in. */
export function toAiStandIns(text: string): string {
  const numbers = poolNumbers();
  return replaceNumbers(text, numbers, (i, original) => sameStyle(original, standIn(i)));
}

/** For the AI's answer: every stand-in goes back to the real test phone number. */
export function fromAiStandIns(text: string): string {
  const numbers = poolNumbers();
  const standIns = numbers.map((_, i) => standIn(i));
  return replaceNumbers(text, standIns, (i, original) => {
    const real = numbers[i];
    const e164 = real.startsWith("+") ? real : `+${digitsOf(real)}`;
    return sameStyle(original, e164);
  });
}

/** The last 9 digits of each test phone number, for the page script that hides them in screenshots. */
export function poolCores(): string[] {
  return poolNumbers().map(core);
}
