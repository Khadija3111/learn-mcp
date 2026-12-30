-- Migration 0003: Row-Level Security policies for multi-tenancy
-- Run on BOTH Neon databases (shared and enterprise)
-- Connector role: step06_connector (NO BYPASSRLS)

-- Enable RLS on all business tables
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;

-- Drop existing policies if they exist (idempotent)
DROP POLICY IF EXISTS tenant_isolation ON public.customers;
DROP POLICY IF EXISTS tenant_isolation ON public.products;
DROP POLICY IF EXISTS tenant_isolation ON public.categories;
DROP POLICY IF EXISTS tenant_isolation ON public.orders;
DROP POLICY IF EXISTS tenant_isolation ON public.order_items;

-- Create RLS policies using app.tenant_id setting
CREATE POLICY tenant_isolation ON public.customers
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE POLICY tenant_isolation ON public.products
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE POLICY tenant_isolation ON public.categories
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE POLICY tenant_isolation ON public.orders
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE POLICY tenant_isolation ON public.order_items
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Grant permissions to connector role (step06_connector) - NO BYPASSRLS
GRANT USAGE ON SCHEMA public TO step06_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO step06_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO step06_connector;

-- Ensure the app.tenant_id setting exists (set by forTenant)
-- This is a runtime GUC, no schema change needed