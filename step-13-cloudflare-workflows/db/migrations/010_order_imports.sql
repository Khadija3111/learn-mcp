-- 010_order_imports.sql
-- Step 12 additive tables for background bulk order imports.
-- Only creates new tables/indexes/policies; never alters or drops existing tables.
-- Safe to re-run (IF NOT EXISTS / conditional policy creation).
-- Apply as owner on the shared step-11 branch and on the enterprise database.

CREATE TABLE IF NOT EXISTS public.order_imports (
  org_id TEXT NOT NULL,
  import_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'refused', 'failed')),
  total_rows INT NOT NULL CHECK (total_rows >= 1 AND total_rows <= 500),
  refusal_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);

CREATE TABLE IF NOT EXISTS public.order_import_rows (
  org_id TEXT NOT NULL,
  import_id TEXT NOT NULL,
  row_number INT NOT NULL CHECK (row_number >= 2),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
  customer_id TEXT,
  order_date TEXT,
  product_id TEXT,
  quantity TEXT,
  order_id TEXT,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES public.order_imports (org_id, import_id)
);

CREATE INDEX IF NOT EXISTS order_import_rows_status_idx
  ON public.order_import_rows (org_id, import_id, status);

ALTER TABLE public.order_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_imports FORCE ROW LEVEL SECURITY;

ALTER TABLE public.order_import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_import_rows FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'order_imports' AND policyname = 'org_isolation'
  ) THEN
    CREATE POLICY org_isolation ON public.order_imports FOR ALL TO step06_connector
      USING (org_id = current_setting('app.tenant_id', true))
      WITH CHECK (org_id = current_setting('app.tenant_id', true));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'order_import_rows' AND policyname = 'org_isolation'
  ) THEN
    CREATE POLICY org_isolation ON public.order_import_rows FOR ALL TO step06_connector
      USING (org_id = current_setting('app.tenant_id', true))
      WITH CHECK (org_id = current_setting('app.tenant_id', true));
  END IF;
END
$$;

GRANT SELECT, INSERT, UPDATE ON public.order_imports TO step06_connector;
GRANT SELECT, INSERT, UPDATE ON public.order_import_rows TO step06_connector;
REVOKE DELETE, TRUNCATE ON public.order_imports FROM step06_connector;
REVOKE DELETE, TRUNCATE ON public.order_import_rows FROM step06_connector;
