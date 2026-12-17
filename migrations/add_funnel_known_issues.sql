-- Migration: known-issue memory for the Funnel Tester.
-- Safe to run more than once. Run this in the Supabase SQL Editor.
--
-- "Mark as known" on an issue stores it here, per website, device and issue code
-- (codes: tester/src/issueCatalog.ts). A known issue stays visible but quiet (grey) and
-- doesn't change the funnel's overall status. It becomes active again when:
--   - its details change (a different fingerprint), or
--   - its expiry date passes.
-- Details are stored as the dashboard showed them: test phone numbers are already labels,
-- and secrets, SMS codes and full phone numbers are never shown there.

CREATE TABLE IF NOT EXISTS funnel_known_issues (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  site TEXT NOT NULL,          -- website host without "www.", e.g. 'example.co.uk'
  device TEXT NOT NULL,        -- 'mobile' | 'desktop' | 'both'
  code TEXT NOT NULL,          -- issue code, e.g. 'JS_ERROR'
  fingerprint TEXT NOT NULL,   -- short hash of the issue's stable details (issueFingerprint)
  title TEXT,                  -- the catalog title when it was marked (for lists)
  detail TEXT,                 -- what the issue said when it was marked
  note TEXT,                   -- optional note: why it's known / who is on it
  expires_at TIMESTAMPTZ,      -- optional: active again after this
  created_by UUID DEFAULT auth.uid(),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT funnel_known_issues_device_check CHECK (device IN ('mobile', 'desktop', 'both')),
  CONSTRAINT funnel_known_issues_unique UNIQUE (site, device, code, fingerprint)
);

CREATE INDEX IF NOT EXISTS idx_funnel_known_issues_site ON funnel_known_issues(site);

ALTER TABLE funnel_known_issues ENABLE ROW LEVEL SECURITY;

-- Internal like funnels: only signed-in users
DROP POLICY IF EXISTS funnel_known_issues_authenticated_all ON funnel_known_issues;
CREATE POLICY funnel_known_issues_authenticated_all ON funnel_known_issues
    FOR ALL TO authenticated USING (true) WITH CHECK (true);
