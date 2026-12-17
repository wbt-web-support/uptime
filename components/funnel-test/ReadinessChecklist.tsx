"use client";

import { useState } from "react";
import { CheckCircle2, ChevronDown, ChevronUp, XCircle } from "lucide-react";
import { catalogEntry, WHO_LABEL } from "@/tester/src/issueCatalog";
import type { ReadyItem } from "@/utils/readiness";

// "Ready for real test?": one line per requirement with a green or red tick. A red line
// opens to show what to do and who does it, from the issue catalog. Nothing secret is
// shown: only whether each value is set, and phone numbers as labels.

export function ReadinessChecklist({ items, loading, error }: { items: ReadyItem[]; loading: boolean; error: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const red = items.filter(i => !i.ok).length;
  return (
    <div className="mb-4 rounded-xl border bg-card p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Ready for real test?</h3>
        {!loading && items.length > 0 && (
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
              red === 0 ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300"
            }`}
          >
            {red === 0 ? "Yes: all green" : `No: ${red} red item${red === 1 ? "" : "s"}`}
          </span>
        )}
      </div>
      {loading && <p className="text-sm text-muted-foreground">Checking...</p>}
      {error && <p className="text-sm text-rose-700 dark:text-rose-400">Couldn&apos;t check the set-up: {error}</p>}
      <ul className="divide-y text-sm">
        {items.map(item => {
          const c = item.issueCode ? catalogEntry(item.issueCode) : null;
          const isOpen = open === item.key;
          return (
            <li key={item.key} className="py-1.5">
              <div className="flex items-start gap-2">
                {item.ok ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-label="OK" />
                ) : (
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" aria-label="Not ready" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2">
                    <span className={item.ok ? "" : "font-medium"}>{item.label}</span>
                    {item.note && <span className="text-xs text-muted-foreground">{item.note}</span>}
                    {c && (
                      <button
                        type="button"
                        onClick={() => setOpen(isOpen ? null : item.key)}
                        className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                      >
                        Who: {WHO_LABEL[c.who]} {isOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                      </button>
                    )}
                  </div>
                  {c && isOpen && (
                    <div className="mt-1.5 space-y-1 rounded-md bg-muted/40 p-2">
                      <p>
                        <span className="font-semibold">Why: </span>
                        {c.why}
                      </p>
                      <div>
                        <span className="font-semibold">What to do:</span>
                        <ol className="list-decimal pl-5">
                          {c.steps.map((s, i) => (
                            <li key={i}>{s}</li>
                          ))}
                        </ol>
                      </div>
                      <p className="text-xs">
                        <span className="font-semibold">Who does it:</span> {WHO_LABEL[c.who]}
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
