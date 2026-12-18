/**
 * The "journey" of one funnel test, in plain words: which page the tester was on, what
 * it pressed or filled in, and where that led. Shared with the dashboard, so this file
 * must not import anything (like issueCatalog.ts).
 */

export interface JourneyPage {
  /** Address without its ?query, which can hold personal details */
  url: string;
  /** The question or heading on screen; "" when none was found */
  question: string;
  /** Changes when the visible text changes */
  sig: number;
}

/** Where something is in the picture, in percent of its width and height */
export interface JourneyBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface JourneyAction {
  kind: "pressed" | "filled" | "chose" | "ticked" | "uploaded";
  /** The words a visitor sees on it */
  name: string;
  /** What was typed or chosen; personal details are only described */
  value?: string;
  box?: JourneyBox;
}

export interface JourneyStep {
  from: JourneyPage;
  did: JourneyAction[];
  /** The page just before, for the boxes; null when no picture could be taken */
  picture: string | null;
  to: JourneyPage;
  /** Safe mode: filled in, but the form was not sent */
  notSent?: boolean;
}

export type Moved = "new-page" | "next-question" | "updated" | "same" | "not-sent";

/** Address without its ?query and without a trailing slash */
export function plainUrl(url: string): string {
  const [noHash, hash = ""] = url.split("#");
  const base = noHash.split("?")[0].replace(/\/+$/, "");
  // "#/step-2" is a page of its own; "#top" is not
  return hash.startsWith("/") ? `${base}#${hash.split("?")[0]}` : base;
}

export function movedBetween(from: JourneyPage, to: JourneyPage): Moved {
  if (plainUrl(from.url) !== plainUrl(to.url)) return "new-page";
  if (from.question !== to.question && to.question) return "next-question";
  return from.sig !== to.sig ? "updated" : "same";
}

/** "/solar-quote" for an address; the website's name for its homepage */
export function pageLabel(url: string): string {
  const m = /^https?:\/\/([^/]+)(.*)$/.exec(plainUrl(url));
  return m ? m[2] || m[1] : url;
}

const QUOTED: Record<JourneyAction["kind"], string> = {
  pressed: "Clicked",
  filled: "Filled in",
  chose: "Chose",
  ticked: "Ticked",
  uploaded: "Uploaded a file to",
};
export const actionVerb = (a: JourneyAction) => QUOTED[a.kind];

// ---------------------------------------------------------------------------
// What the dashboard shows
// ---------------------------------------------------------------------------

export interface JourneyCard {
  /** 1, 2, 3... as the reader counts them */
  number: number;
  /** The step number in the technical report */
  step: number;
  url: string;
  question: string;
  did: JourneyAction[];
  picture: string | null;
  /** Older reports only have a picture of the page afterwards */
  pictureIsAfter: boolean;
  moved: Moved | null;
  wentTo: { url: string; question: string } | null;
  /** A picture of where it ended up, when the next card doesn't show it */
  afterPicture: string | null;
  /** Tries before this step where nothing was pressed */
  missedTries: number;
}

export type JourneyEnd = "finished" | "stopped-before-send" | "stopped-by-user" | "failed";

export interface Journey {
  cards: JourneyCard[];
  end: JourneyEnd;
  /** Made before pictures of each click were saved */
  old: boolean;
  /** The last screen of a finished test */
  lastPicture: string | null;
  lastUrl: string | null;
}

interface StepLike {
  stepNumber: number;
  url: string;
  actions: { type: string; selector: string; value?: string }[];
  screenshot: string;
  journey?: JourneyStep;
}

// Older reports, or a button the page names a little differently (a curly apostrophe):
// its words from the technical selector, when it has them
export function actionFromSelector(a: { type: string; selector: string; value?: string }): JourneyAction {
  const text = /:(?:has-text|text-is)\((["'])(.*)\1\)/.exec(a.selector)?.[2];
  const words = (/[#.]([A-Za-z][\w-]*)/.exec(a.selector)?.[1] ?? "").replace(/[-_]+/g, " ").replace(/\d+$/, "").trim();
  const kind = ({ fill: "filled", select: "chose", check: "ticked", upload: "uploaded" } as Record<string, JourneyAction["kind"]>)[a.type] ?? "pressed";
  return { kind, name: text || words || "a button on the page", ...(a.value && kind !== "pressed" ? { value: describeValue(a.value, a.selector) } : {}) };
}

/** What was typed, with personal details only described */
export function describeValue(value: string, hint = ""): string {
  if (/@/.test(value)) return "a test email address";
  if (/\*{3,}/.test(value) || /otp|passcode|verif/i.test(hint)) return "the SMS code (hidden)";
  if (/^Number \d/.test(value) || value.replace(/\D/g, "").length >= 9) return "a test phone number";
  return value.slice(0, 80);
}

export function buildJourney(report: { steps?: StepLike[]; completed: boolean; failure: string | null }): Journey {
  const steps = report.steps ?? [];
  const failure = report.failure ?? "";
  const end: JourneyEnd = report.completed
    ? "finished"
    : /^Stopped by safe mode/i.test(failure)
      ? "stopped-before-send"
      : /^Stopped by user|interrupted/i.test(failure)
        ? "stopped-by-user"
        : "failed";
  const old = steps.length > 0 && !steps.some((s) => s.journey);

  const cards: JourneyCard[] = [];
  let missed = 0;
  steps.forEach((s, i) => {
    const last = i === steps.length - 1;
    const j = s.journey;
    const did = j ? j.did : (s.actions ?? []).map(actionFromSelector);
    if (did.length === 0) {
      // The end screen of a finished test is shown on its own, not as a step
      if (last && report.completed) return;
      // Nothing was pressed: part of the next step, unless the test ended here
      if (!last) {
        missed++;
        return;
      }
    }
    // The next step saw the page once it had settled: better than right after the click
    const next = steps[i + 1];
    const to = next?.journey?.from ?? j?.to ?? null;
    const moved: Moved | null = j && to ? (j.notSent ? "not-sent" : movedBetween(j.from, to)) : null;
    cards.push({
      number: cards.length + 1,
      step: s.stepNumber,
      url: j ? j.from.url : plainUrl(s.url),
      question: j?.from.question ?? "",
      did,
      picture: j ? j.picture : s.screenshot,
      pictureIsAfter: !j,
      moved,
      wentTo: to ? { url: to.url, question: to.question } : null,
      afterPicture: j && last ? s.screenshot : null,
      missedTries: missed,
    });
    missed = 0;
  });
  const lastStep = steps[steps.length - 1];
  return {
    cards,
    end,
    old,
    lastPicture: report.completed ? lastStep?.screenshot ?? null : null,
    lastUrl: lastStep ? plainUrl(lastStep.url) : null,
  };
}

/**
 * Did the walker leave this selector alone? Its action notes say so in one of these
 * ways (see applyActions): a click held back, an already answered single-choice
 * question, a read-only field, or the page's "Skip to content" link. The note may name
 * the selector with ":visible" added. Also an action that couldn't be done: its selector
 * wasn't on the page, or the action failed.
 */
export function wasSkipped(notes: string[], selector: string): boolean {
  const names = [`"${selector}"`, `"${selector}:visible"`];
  return notes.some(
    (n) =>
      names.some((q) => n.startsWith(`skipped click on ${q}`) || n.startsWith(`skipped fill on ${q}`) || n.startsWith(`skipped ${q}`) || n.startsWith(`didn't press ${q}`)) ||
      (/^selector not found in frame \d+: /.test(n) && n.endsWith(`: "${selector}"`)) ||
      new RegExp(`^action failed \\(\\w+ ${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} in frame \\d+\\)`).test(n)
  );
}

/**
 * Something broken on a page, shown on a picture with a red box around it: a picture
 * that doesn't load, a link to a page that doesn't exist, or a quote button that does
 * nothing.
 */
export interface PageProblem {
  kind: "image" | "link" | "button";
  /** The picture's or link's address, or the button's words */
  target: string;
  /** The words on the link, when it has any */
  text?: string;
  /** What the server answered (404, 500...), or why it didn't answer */
  status: number | string | null;
  /** Why it is a problem, in plain words */
  why: string;
  /** The page with the problem in view, and where it is on that picture (percent) */
  picture: string | null;
  box: JourneyBox | null;
}

/** Why a picture counts as broken, in plain words. */
export function imageWhy(status: number | string | null): string {
  if (status === 404 || status === 410) return `The picture can't be found: the server answers ${status}, so the visitor sees a blank box.`;
  if (typeof status === "number") return `The server answers ${status} instead of sending the picture, so the visitor sees a blank box.`;
  return "The picture doesn't load, so the visitor sees a blank box or a broken-picture icon.";
}

/** Why a link counts as broken, in plain words. */
export function linkWhy(status: number | string | null): string {
  if (status === 404 || status === 410) return `The page it opens doesn't exist (${status}).`;
  if (typeof status === "number") return `The page it opens has a server error (${status}).`;
  return `The page it opens doesn't answer${status ? ` (${status})` : ""}.`;
}
