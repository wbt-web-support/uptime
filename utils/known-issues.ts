"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createClient } from "@/utils/supabase/client";

// The known-issue memory (table funnel_known_issues, migrations/add_funnel_known_issues.sql).
// An issue marked as known stays visible but quiet, and doesn't change a funnel's overall
// status, until its details change (another fingerprint) or its expiry date passes.

import type { IssueDevice } from "@/utils/site-issues";
export type { IssueDevice };

export interface KnownIssue {
  id: string;
  site: string;
  device: IssueDevice;
  code: string;
  fingerprint: string;
  title: string | null;
  detail: string | null;
  note: string | null;
  expires_at: string | null;
  created_at: string;
}

/** What identifies an issue for the memory */
export interface IssueIdentity {
  device: IssueDevice;
  code: string;
  fingerprint: string;
}

export const bareSite = (hostOrUrl: string) => {
  try {
    return new URL(hostOrUrl.includes("://") ? hostOrUrl : `https://${hostOrUrl}`).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return hostOrUrl.toLowerCase().replace(/^www\./, "");
  }
};

const live = (k: KnownIssue, now: number) => !k.expires_at || new Date(k.expires_at).getTime() > now;

/** The known entry that quiets this issue on this website, if any (not expired, same details). */
export function findKnown(known: KnownIssue[], site: string, issue: IssueIdentity, now = Date.now()): KnownIssue | null {
  const s = bareSite(site);
  return known.find(k => k.site === s && k.device === issue.device && k.code === issue.code && k.fingerprint === issue.fingerprint && live(k, now)) ?? null;
}

// The table may not exist yet (migration not run): the pages keep working, without the memory
const tableMissing = (msg: string) => /funnel_known_issues|does not exist|schema cache|relation/i.test(msg);

export interface KnownIssuesApi {
  known: KnownIssue[];
  loaded: boolean;
  /** Set when the table isn't there yet: run migrations/add_funnel_known_issues.sql */
  missingTable: boolean;
  error: string;
  find: (site: string, issue: IssueIdentity) => KnownIssue | null;
  mark: (site: string, issue: IssueIdentity & { title: string; detail: string }, note: string, expiresAt: string | null) => Promise<void>;
  unmark: (id: string) => Promise<void>;
}

/** Known issues for these websites (all websites when sites is null). */
export function useKnownIssues(sites: string[] | null): KnownIssuesApi {
  const supabase = useMemo(() => createClient(), []);
  const [known, setKnown] = useState<KnownIssue[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [missingTable, setMissingTable] = useState(false);
  const [error, setError] = useState("");
  const siteKey = sites === null ? "*" : Array.from(new Set(sites.map(bareSite))).sort().join(",");

  const load = useCallback(async () => {
    let q = supabase.from("funnel_known_issues").select("*").order("created_at", { ascending: false }).limit(2000);
    if (siteKey !== "*") q = q.in("site", siteKey ? siteKey.split(",") : ["-"]);
    const { data, error: err } = await q;
    if (err) {
      if (tableMissing(err.message)) setMissingTable(true);
      else setError(err.message);
    } else {
      setKnown((data ?? []) as KnownIssue[]);
      setMissingTable(false);
    }
    setLoaded(true);
  }, [supabase, siteKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const find = useCallback((site: string, issue: IssueIdentity) => findKnown(known, site, issue), [known]);

  const mark: KnownIssuesApi["mark"] = async (site, issue, note, expiresAt) => {
    setError("");
    const row = {
      site: bareSite(site),
      device: issue.device,
      code: issue.code,
      fingerprint: issue.fingerprint,
      title: issue.title.slice(0, 200),
      detail: issue.detail.slice(0, 1000),
      note: note.trim().slice(0, 500) || null,
      expires_at: expiresAt,
    };
    const { error: err } = await supabase.from("funnel_known_issues").upsert(row, { onConflict: "site,device,code,fingerprint" });
    if (err) {
      if (tableMissing(err.message)) setMissingTable(true);
      throw new Error(tableMissing(err.message) ? "The known-issue table isn't set up yet: run migrations/add_funnel_known_issues.sql in Supabase." : err.message);
    }
    await load();
  };

  const unmark = async (id: string) => {
    setError("");
    const { error: err } = await supabase.from("funnel_known_issues").delete().eq("id", id);
    if (err) throw new Error(err.message);
    await load();
  };

  return { known, loaded, missingTable, error, find, mark, unmark };
}
