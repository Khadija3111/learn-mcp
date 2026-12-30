-- 011_reports.sql
-- Step 13 additive table for durable sales report runs.
-- Only creates a new table/index/policy and grants; never alters or drops existing tables.
-- Safe to re-run (IF NOT EXISTS / conditional policy creation).

CREATE TABLE IF NOT EXISTS public.reports (
  org_id TEXT NOT NULL,
  report_id TEXT NOT NULL,
  started_by TEXT NOT NULL,
  year INT NOT NULL CHECK (year >= 2000 AND year <= 2100),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'awaiting_approval', 'approved', 'published', 'refused', 'expired', 'failed')),
  current_step TEXT,
  summary JSONB,
  error TEXT,
  refusal_reason TEXT,
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, report_id)
);

CREATE INDEX IF NOT EXISTS reports_org_started_by_created_idx
  ON public.reports (org_id, started_by, created_at DESC);

ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'reports' AND policyname = 'org_isolation'
  ) THEN
    CREATE POLICY org_isolation ON public.reports FOR ALL TO step06_connector
      USING (org_id = current_setting('app.tenant_id', true))
      WITH CHECK (org_id = current_setting('app.tenant_id', true));
  END IF;
END
$$;

GRANT SELECT, INSERT, UPDATE ON public.reports TO step06_connector;
REVOKE DELETE, TRUNCATE ON public.reports FROM step06_connector;
