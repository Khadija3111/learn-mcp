-- 012_sales_report_tasks.sql
-- Step 14 additive table for Workflow-backed Task state and input_required answers.
-- Only creates a new table/index/policy and grants; never alters or drops existing tables.
-- Safe to re-run (IF NOT EXISTS / conditional policy creation).

CREATE TABLE IF NOT EXISTS public.sales_report_tasks (
  org_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  started_by TEXT NOT NULL,
  year INT NOT NULL CHECK (year >= 2000 AND year <= 2100),
  months INT NOT NULL DEFAULT 12 CHECK (months >= 1 AND months <= 60),
  status TEXT NOT NULL DEFAULT 'working'
    CHECK (status IN ('working', 'input_required', 'completed', 'failed', 'cancelled')),
  status_message TEXT,
  input_requests JSONB,
  input_responses JSONB,
  result JSONB,
  error JSONB,
  ttl_ms BIGINT,
  poll_interval_ms INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, task_id)
);

CREATE INDEX IF NOT EXISTS sales_report_tasks_org_started_by_created_idx
  ON public.sales_report_tasks (org_id, started_by, created_at DESC);

ALTER TABLE public.sales_report_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_report_tasks FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'sales_report_tasks' AND policyname = 'org_isolation'
  ) THEN
    CREATE POLICY org_isolation ON public.sales_report_tasks FOR ALL TO step06_connector
      USING (org_id = current_setting('app.tenant_id', true))
      WITH CHECK (org_id = current_setting('app.tenant_id', true));
  END IF;
END
$$;

GRANT SELECT, INSERT, UPDATE ON public.sales_report_tasks TO step06_connector;
REVOKE DELETE, TRUNCATE ON public.sales_report_tasks FROM step06_connector;
