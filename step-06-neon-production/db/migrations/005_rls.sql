-- 005_rls.sql
-- Row-Level Security for step-06 connector role
-- Run as owner (neondb_owner) on dev branch, then step-06 branch (direct host, pooling off)
-- Re-runnable: wrapped in transaction, DROP POLICY IF EXISTS before CREATE

BEGIN;

-- 1. Revoke everything from connector on public and staging schemas
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM step06_connector;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM step06_connector;
REVOKE ALL ON ALL TABLES IN SCHEMA staging FROM step06_connector;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA staging FROM step06_connector;

-- 2. Schema USAGE for connector (must have to reach tables)
GRANT USAGE ON SCHEMA public TO step06_connector;
GRANT USAGE ON SCHEMA staging TO step06_connector;

-- 3. Prevent schema modification
REVOKE CREATE ON SCHEMA public FROM PUBLIC, step06_connector;
REVOKE CREATE ON SCHEMA staging FROM PUBLIC, step06_connector;

-- 4. Business tables: enable + force RLS, policy, grants
-- Categories
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON public.categories;
CREATE POLICY org_isolation ON public.categories FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT ON public.categories TO step06_connector;
REVOKE TRUNCATE ON public.categories FROM step06_connector;
REVOKE TRUNCATE ON public.categories FROM neondb_owner;

-- Customers
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON public.customers;
CREATE POLICY org_isolation ON public.customers FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT ON public.customers TO step06_connector;
REVOKE TRUNCATE ON public.customers FROM step06_connector;
REVOKE TRUNCATE ON public.customers FROM neondb_owner;

-- Products
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON public.products;
CREATE POLICY org_isolation ON public.products FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT ON public.products TO step06_connector;
REVOKE TRUNCATE ON public.products FROM step06_connector;
REVOKE TRUNCATE ON public.products FROM neondb_owner;

-- Orders
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON public.orders;
CREATE POLICY org_isolation ON public.orders FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT ON public.orders TO step06_connector;
REVOKE TRUNCATE ON public.orders FROM step06_connector;
REVOKE TRUNCATE ON public.orders FROM neondb_owner;

-- Order items
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON public.order_items;
CREATE POLICY org_isolation ON public.order_items FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT ON public.order_items TO step06_connector;
REVOKE TRUNCATE ON public.order_items FROM step06_connector;
REVOKE TRUNCATE ON public.order_items FROM neondb_owner;

-- 5. Staging tables with org_id (flat_sales is read by compare_designs)
-- Enable+force RLS and grant SELECT on all staging tables that have org_id
-- so describe_schema continues to work through forTenant

ALTER TABLE staging.flat_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON staging.flat_sales;
CREATE POLICY org_isolation ON staging.flat_sales FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT ON staging.flat_sales TO step06_connector;
REVOKE TRUNCATE ON staging.flat_sales FROM step06_connector;
REVOKE TRUNCATE ON staging.flat_sales FROM neondb_owner;

ALTER TABLE staging.orders_1nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.orders_1nf FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON staging.orders_1nf;
CREATE POLICY org_isolation ON staging.orders_1nf FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT ON staging.orders_1nf TO step06_connector;
REVOKE TRUNCATE ON staging.orders_1nf FROM step06_connector;
REVOKE TRUNCATE ON staging.orders_1nf FROM neondb_owner;

ALTER TABLE staging.order_items_1nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.order_items_1nf FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON staging.order_items_1nf;
CREATE POLICY org_isolation ON staging.order_items_1nf FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT ON staging.order_items_1nf TO step06_connector;
REVOKE TRUNCATE ON staging.order_items_1nf FROM step06_connector;
REVOKE TRUNCATE ON staging.order_items_1nf FROM neondb_owner;

ALTER TABLE staging.orders_2nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.orders_2nf FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON staging.orders_2nf;
CREATE POLICY org_isolation ON staging.orders_2nf FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT ON staging.orders_2nf TO step06_connector;
REVOKE TRUNCATE ON staging.orders_2nf FROM step06_connector;
REVOKE TRUNCATE ON staging.orders_2nf FROM neondb_owner;

ALTER TABLE staging.order_items_2nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.order_items_2nf FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON staging.order_items_2nf;
CREATE POLICY org_isolation ON staging.order_items_2nf FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT ON staging.order_items_2nf TO step06_connector;
REVOKE TRUNCATE ON staging.order_items_2nf FROM step06_connector;
REVOKE TRUNCATE ON staging.order_items_2nf FROM neondb_owner;

ALTER TABLE staging.products_2nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.products_2nf FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON staging.products_2nf;
CREATE POLICY org_isolation ON staging.products_2nf FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT ON staging.products_2nf TO step06_connector;
REVOKE TRUNCATE ON staging.products_2nf FROM step06_connector;
REVOKE TRUNCATE ON staging.products_2nf FROM neondb_owner;

-- 6. Explicitly NO access to schema_migrations
REVOKE ALL ON public.schema_migrations FROM step06_connector;

COMMIT;