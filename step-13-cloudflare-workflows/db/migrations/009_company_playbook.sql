-- 009_company_playbook.sql
-- Step 10: Per-company sales playbook served as a Skill
-- Run as owner (neondb_owner) on the shared step-12 branch only.
-- No seed rows: a company's playbook is created by its admin through update_company_playbook.

BEGIN;

CREATE TABLE IF NOT EXISTS public.company_playbook (
  company_id TEXT PRIMARY KEY,
  sales_targets TEXT NOT NULL DEFAULT '',
  product_terms TEXT NOT NULL DEFAULT '',
  signoff_steps TEXT NOT NULL DEFAULT '',
  version INT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Same tenant isolation pattern as the other business tables, keyed by company_id.
ALTER TABLE public.company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbook FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_isolation ON public.company_playbook;
CREATE POLICY org_isolation ON public.company_playbook FOR ALL TO step06_connector
  USING (company_id = current_setting('app.tenant_id', true))
  WITH CHECK (company_id = current_setting('app.tenant_id', true));

-- A new table gets no grants automatically, so grant exactly what the app needs.
-- Revoke first in case default privileges added extra rights (e.g. DELETE).
REVOKE ALL ON public.company_playbook FROM step06_connector;
GRANT SELECT, INSERT, UPDATE ON public.company_playbook TO step06_connector;
REVOKE TRUNCATE ON public.company_playbook FROM step06_connector;
REVOKE TRUNCATE ON public.company_playbook FROM neondb_owner;

COMMIT;
