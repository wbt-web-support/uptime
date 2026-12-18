"use client";

// One funnel test as a story anyone can follow: the page, what was clicked (marked on a
// picture of it), and where that led. Built from tester/src/journey.ts.

import { useState } from "react";
import { ArrowDown, Check, CircleDashed, ExternalLink, Flag, MapPin, MousePointerClick, Navigation, Play, X } from "lucide-react";
import { actionVerb, buildJourney, pageLabel, type JourneyAction, type JourneyBox, type JourneyCard, type PageProblem } from "@/tester/src/journey";
import type { FinalActionLike, WalkReport } from "@/utils/funnel-report";

interface Props {
  report: WalkReport;
  pictureUrl: (path: string) => string;
  /** Why a failed test stopped, in plain words */
  problem?: { title: string; what: string; fix: string } | null;
}

// A picture of the page with what was clicked (or what is broken) marked on it
export function Picture({ src, alt, boxes = [], mobile }: { src: string; alt: string; boxes?: { box: JourneyBox; number: number | null }[]; mobile: boolean }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div className={`flex items-center justify-center rounded-lg border border-dashed bg-muted/40 p-8 text-center text-sm text-muted-foreground ${mobile ? "max-w-[260px]" : ""}`}>
        This picture is no longer saved. Run the test again to get new ones.
      </div>
    );
  }
  return (
    <a href={src} target="_blank" rel="noopener noreferrer" title="Open the full picture" className={`relative block overflow-hidden rounded-lg border bg-muted ${mobile ? "max-w-[260px]" : ""}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} className="block w-full" />
      {boxes.map(({ box, number }, i) => (
        <span
          key={i}
          aria-hidden
          className="absolute rounded-md border-[3px] border-rose-500"
          style={{
            left: `${box.x}%`,
            top: `${box.y}%`,
            width: `${box.w}%`,
            height: `${box.h}%`,
            // One thing clicked: dim everything around it
            boxShadow: boxes.length === 1 ? "0 0 0 2000px rgba(0,0,0,0.38)" : "0 0 0 2px rgba(255,255,255,0.8)",
          }}
        >
          {number !== null && (
            <span className="absolute -right-2.5 -top-2.5 flex h-5 w-5 items-center justify-center rounded-full bg-rose-500 text-[11px] font-bold text-white">{number}</span>
          )}
        </span>
      ))}
    </a>
  );
}

function Row({ icon: Icon, label, children }: { icon: typeof MapPin; label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted">
        <Icon className="h-4 w-4 text-foreground/70" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-muted-foreground">{label}</p>
        <div className="mt-0.5 text-[15px] leading-relaxed text-foreground">{children}</div>
      </div>
    </div>
  );
}

const Words = ({ children }: { children: React.ReactNode }) => (
  <span className="inline-block max-w-full break-words rounded-md border border-rose-300 bg-rose-50 px-2 py-0.5 font-semibold text-rose-900 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200">
    {children}
  </span>
);

function Did({ a, number }: { a: JourneyAction; number: number | null }) {
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {number !== null && <span className="flex h-5 w-5 items-center justify-center rounded-full bg-rose-500 text-[11px] font-bold text-white">{number}</span>}
      <span>{actionVerb(a)}</span>
      <Words>{a.name}</Words>
      {a.value && (
        <span>
          with <span className="font-semibold">{a.value}</span>
        </span>
      )}
    </li>
  );
}

function WentTo({ card }: { card: JourneyCard }) {
  const q = card.wentTo?.question;
  const question = q ? <span className="font-semibold">“{q}”</span> : null;
  switch (card.moved) {
    case "new-page":
      return (
        <>
          A new page, <span className="break-all font-semibold">{pageLabel(card.wentTo!.url)}</span>
          {question && <>: {question}</>}
        </>
      );
    case "next-question":
      return <>The next question on the same page: {question}</>;
    case "updated":
      return <>The same question, but the page changed or showed something new.</>;
    case "same":
      return <span className="text-amber-800 dark:text-amber-300">Nowhere. The page stayed the same.</span>;
    case "not-sent":
      return <>Nowhere yet. The details were filled in, but Submit was not pressed.</>;
    default:
      return <>Not saved in this older test.</>;
  }
}

function StepCard({ card, mobile, pictureUrl }: { card: JourneyCard; mobile: boolean; pictureUrl: Props["pictureUrl"] }) {
  const many = card.did.length > 1;
  const boxes = card.did.flatMap((a, i) => (a.box ? [{ box: a.box, number: many ? i + 1 : null }] : []));
  const title = card.question || (card.number === 1 ? "The first page" : "This page has no heading");
  return (
      <article className="overflow-hidden rounded-xl border bg-card">
        <header className="flex items-start gap-3 border-b px-5 py-4">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand text-sm font-bold text-white">{card.number}</span>
          <h4 className="min-w-0 pt-0.5 text-lg font-semibold leading-snug text-foreground">{title}</h4>
        </header>
        <div className={`grid gap-6 p-5 ${mobile ? "sm:grid-cols-[260px_minmax(0,1fr)]" : "lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"}`}>
          <div>
            {card.picture ? (
              <Picture
                src={pictureUrl(card.picture)}
                alt={`Step ${card.number}: ${title}${card.did[0] ? `. ${actionVerb(card.did[0])} "${card.did[0].name}"` : ""}`}
                boxes={boxes}
                mobile={mobile}
              />
            ) : (
              <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">No picture was saved for this step.</div>
            )}
            <p className="mt-2 text-xs text-muted-foreground">
              {card.pictureIsAfter
                ? "The page just after the click."
                : boxes.length > 0
                  ? "The page just before the click. The red box shows what was used."
                  : "The page at this step."}
            </p>
          </div>
          <div className="space-y-5">
            <Row icon={MapPin} label="Page">
              <a href={card.url} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-full items-center gap-1.5 break-all underline-offset-4 hover:underline">
                {pageLabel(card.url)} <ExternalLink className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="opens the page" />
              </a>
            </Row>
            <Row icon={MousePointerClick} label="What the tester did">
              {card.did.length > 0 ? (
                <ul className="space-y-1.5">
                  {card.did.map((a, i) => (
                    <Did key={i} a={a} number={many ? i + 1 : null} />
                  ))}
                </ul>
              ) : (
                "Nothing. It found nothing it could click here."
              )}
              {card.missedTries > 0 && (
                <p className="mt-1.5 text-sm text-muted-foreground">
                  The tester needed {card.missedTries + 1} tries to find this. That is about our tester, not the website.
                </p>
              )}
            </Row>
            <Row icon={Navigation} label="Where it went">
              <WentTo card={card} />
            </Row>
          </div>
        </div>
      </article>
  );
}

// The buttons pressed on the results page, and what each one opened
function ResultButtons({ actions }: { actions: FinalActionLike[] }) {
  return (
    <ul className="mt-4 divide-y rounded-lg border bg-background">
      {actions.map((a, i) => (
        <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-3 text-[15px]">
          {a.error ? <X className="h-4 w-4 text-red-600" aria-label="Failed" /> : <Check className="h-4 w-4 text-green-600" aria-label="Worked" />}
          Clicked <Words>{a.label}</Words>
          <span className="min-w-0 break-words text-muted-foreground">
            {a.error ? a.error : a.warning ? a.warning : <>and it opened <span className="break-all font-medium text-foreground">{pageLabel(a.resultingUrl)}</span></>}
          </span>
        </li>
      ))}
    </ul>
  );
}

const NOT_TESTED = ["Pressing Submit", "The SMS code, if the form asks for one", "The thank-you or results page, with its prices and buttons", "The emails, and the lead in the admin dashboard"];

const END = {
  finished: { title: "Finished: the form works to the end", short: "Finished", Icon: Check, look: "border-green-300 bg-green-50 dark:border-green-900 dark:bg-green-950/30", badge: "bg-green-600" },
  "stopped-before-send": { title: "Stopped here on purpose, before Submit", short: "Stopped before Submit", Icon: Flag, look: "border-sky-300 bg-sky-50 dark:border-sky-900 dark:bg-sky-950/30", badge: "bg-sky-600" },
  "stopped-by-user": { title: "Stopped before the end", short: "Stopped", Icon: Flag, look: "border-border bg-muted/40", badge: "bg-slate-500" },
  failed: { title: "The test got stuck here", short: "Got stuck", Icon: X, look: "border-red-300 bg-red-50 dark:border-red-900 dark:bg-red-950/30", badge: "bg-red-600" },
} as const;

const PROBLEM_TITLE: Record<PageProblem["kind"], string> = { image: "Picture not loading", link: "Broken link", button: "Button not working" };

// Everything broken that the tester found on the quote form's pages, with a picture of each
function ProblemsFound({ report, pictureUrl, mobile }: { report: WalkReport; pictureUrl: (path: string) => string; mobile: boolean }) {
  const found = report.steps.flatMap((s) => (s.problems ?? []).map((p) => ({ ...p, step: s.stepNumber, url: s.url })));
  if (found.length === 0) return null;
  return (
    <div className="rounded-xl border border-red-300 bg-red-50/60 p-5 dark:border-red-900 dark:bg-red-950/20">
      <h3 className="text-lg font-semibold text-foreground">
        Broken {found.length === 1 ? "thing" : "things"} found in the quote form ({found.length})
      </h3>
      <p className="mt-1 text-sm text-muted-foreground">The red box shows where it is on the page. The tester didn't change anything on the website.</p>
      <ul className="mt-4 space-y-5">
        {found.map((p, i) => (
          <li key={i} className={`grid gap-4 rounded-lg border bg-card p-4 ${mobile ? "sm:grid-cols-[260px_1fr]" : "lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"}`}>
            {p.picture ? (
              <Picture src={pictureUrl(p.picture)} alt={`${PROBLEM_TITLE[p.kind]} on step ${p.step}`} boxes={p.box ? [{ box: p.box, number: null }] : []} mobile={mobile} />
            ) : (
              <div className="flex items-center justify-center rounded-lg border border-dashed bg-muted/40 p-6 text-center text-sm text-muted-foreground">
                No picture: it couldn't be shown on the screen.
              </div>
            )}
            <div className="min-w-0 space-y-2 text-[15px]">
              <p className="font-semibold text-red-700 dark:text-red-400">{PROBLEM_TITLE[p.kind]}</p>
              <p>
                <span className="text-muted-foreground">Where: </span>step {p.step}, page <span className="break-all font-medium">{pageLabel(p.url)}</span>
              </p>
              {p.text && (
                <p>
                  <span className="text-muted-foreground">Link text: </span>"{p.text}"
                </p>
              )}
              <p>
                <span className="text-muted-foreground">Why: </span>
                {p.why}
              </p>
              <p className="break-all text-sm">
                <span className="text-muted-foreground">{p.kind === "image" ? "Picture address" : "Goes to"}: </span>
                <a href={p.target} target="_blank" rel="noopener noreferrer" className="text-brand underline underline-offset-2">
                  {p.target}
                </a>
              </p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function JourneyView({ report, pictureUrl, problem }: Props) {
  const j = buildJourney(report);
  const mobile = report.viewport === "mobile";
  const end = END[j.end];
  const last = j.cards[j.cards.length - 1];
  const buttons = report.finalActions ?? [];

  return (
    <section aria-label="What the tester did, step by step" className="space-y-6">
      {/* The whole test in one look */}
      <div className="rounded-xl border bg-card p-5">
        <h3 className="text-xl font-semibold text-foreground">What the tester did</h3>
        <p className="mt-1.5 max-w-prose text-[15px] leading-relaxed text-muted-foreground">
          The tester opened the website on a {mobile ? "phone" : "computer"} screen and used the form like a customer would. Each step below shows the page, what it clicked, and where that
          click went.
        </p>
        {j.old && (
          <p className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            This test is from before clicks were marked on pictures. Run the test again to see every click and where it went.
          </p>
        )}
        {j.cards.length > 0 && (
          <ol className="mt-5 gap-x-10 md:columns-2 [&>li]:break-inside-avoid">
            <li className="flex items-baseline gap-3 rounded-md px-2 py-1.5 text-[15px]">
              <Play className="h-4 w-5 shrink-0 translate-y-0.5 text-brand" aria-hidden />
              <span className="min-w-0">
                Opened <span className="break-all font-medium">{pageLabel(report.startUrl)}</span>
              </span>
            </li>
            {j.cards.map((c) => (
              <li key={c.number}>
                <a href={`#journey-${c.number}`} className="flex items-baseline gap-3 rounded-md px-2 py-1.5 text-[15px] hover:bg-muted">
                  <span className="w-5 shrink-0 text-right font-semibold tabular-nums text-brand">{c.number}</span>
                  <span className="min-w-0">
                    <span className="block text-sm text-muted-foreground">{c.question || "Page without a heading"}</span>
                    <span className="block font-semibold text-foreground">
                      {c.did.length === 0 ? "nothing clicked" : c.did.length > 2 ? `${c.did.length} fields filled in` : c.did.map((a) => a.value ?? a.name).join(", ")}
                    </span>
                  </span>
                </a>
              </li>
            ))}
            <li className="flex items-baseline gap-3 rounded-md px-2 py-1.5 text-[15px] font-semibold">
              <end.Icon className="h-4 w-5 shrink-0 translate-y-0.5" aria-hidden /> {end.short}
            </li>
          </ol>
        )}
      </div>

      {/* Broken pictures and links found on the quote form, each marked in red */}
      <ProblemsFound report={report} pictureUrl={pictureUrl} mobile={mobile} />

      {j.cards.length > 0 && (
        <ol className="space-y-2">
          {j.cards.map((c, i) => (
            <li key={c.number} id={`journey-${c.number}`} className="scroll-mt-24">
              {i > 0 && <ArrowDown className="mx-auto mb-2 h-5 w-5 text-muted-foreground" aria-hidden />}
              <StepCard card={c} mobile={mobile} pictureUrl={pictureUrl} />
            </li>
          ))}
        </ol>
      )}

      {/* Where it ended, and what nobody has checked yet */}
      <div className={`rounded-xl border p-5 ${end.look}`}>
        <div className="flex items-center gap-3">
          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white ${end.badge}`}>
            <end.Icon className="h-4 w-4" aria-hidden />
          </span>
          <h3 className="text-lg font-semibold text-foreground">{end.title}</h3>
        </div>
        <div className="mt-3 text-[15px] leading-relaxed text-foreground">
          {j.end === "stopped-before-send" && (
            <>
              <p className="max-w-prose">Every step up to the contact details worked. The tester did not press Submit, so no lead was created. These parts have not been tested:</p>
              <ul className="mt-3 space-y-1.5">
                {NOT_TESTED.map((t) => (
                  <li key={t} className="flex items-baseline gap-2.5">
                    <CircleDashed className="h-4 w-4 shrink-0 translate-y-0.5 text-muted-foreground" aria-hidden /> {t}
                  </li>
                ))}
              </ul>
            </>
          )}
          {j.end === "finished" && (
            <p className="max-w-prose">
              The form was sent and the last page opened{j.lastUrl ? <>: <span className="break-all font-semibold">{pageLabel(j.lastUrl)}</span></> : null}.
              {buttons.length > 0 ? " Then the tester tried the buttons on that page:" : ""}
            </p>
          )}
          {j.end === "stopped-by-user" && <p>Someone stopped the test, or it was interrupted. Run it again to see the rest.</p>}
          {j.end === "failed" && (
            <div className="max-w-prose space-y-2">
              {last && (
                <p>
                  It stopped at step {last.number}, on <span className="break-all font-semibold">{pageLabel(last.url)}</span>. Nothing after that was tested.
                </p>
              )}
              {problem && (
                <>
                  <p>
                    <span className="font-semibold">{problem.title}.</span> {problem.what}
                  </p>
                  <p>
                    <span className="font-semibold">How to fix it:</span> {problem.fix}
                  </p>
                </>
              )}
            </div>
          )}
        </div>
        {j.end === "finished" && buttons.length > 0 && <ResultButtons actions={buttons} />}
        {(j.lastPicture ?? last?.afterPicture) && (
          <div className="mt-5 max-w-2xl">
            <Picture src={pictureUrl((j.lastPicture ?? last?.afterPicture)!)} alt="The last screen of the test" mobile={mobile} />
            <p className="mt-2 text-xs text-muted-foreground">The last screen of the test.</p>
          </div>
        )}
      </div>
    </section>
  );
}
