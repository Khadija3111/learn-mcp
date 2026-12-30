-- 007_semantic_search.sql
-- Step 8: Semantic search with pgvector
-- Run on BOTH Neon databases (shared and enterprise)
-- Connector role: step06_connector (NO BYPASSRLS)

-- Enable vector extension on both databases
CREATE EXTENSION IF NOT EXISTS vector;

-- -------------------------------------------------------
-- policy_documents table
-- Stores policy documents per company
-- -------------------------------------------------------
CREATE TABLE public.policy_documents (
  org_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

-- Enable RLS on policy_documents and force it
ALTER TABLE public.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_documents FORCE ROW LEVEL SECURITY;

-- Force RLS policy using app.tenant_id setting
DROP POLICY IF EXISTS org_isolation ON public.policy_documents;
CREATE POLICY org_isolation ON public.policy_documents FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Grant permissions to connector role
GRANT SELECT, INSERT, UPDATE ON public.policy_documents TO step06_connector;
REVOKE TRUNCATE ON public.policy_documents FROM step06_connector;
REVOKE TRUNCATE ON public.policy_documents FROM neondb_owner;

-- -------------------------------------------------------
-- policy_passages table
-- Stores individual passage chunks with embeddings
-- -------------------------------------------------------
CREATE TABLE public.policy_passages (
  org_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  line INT NOT NULL,
  content TEXT NOT NULL,
  embedding vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES public.policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- Enable RLS on policy_passages and force it
ALTER TABLE public.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_passages FORCE ROW LEVEL SECURITY;

-- Force RLS policy using app.tenant_id setting
DROP POLICY IF EXISTS org_isolation ON public.policy_passages;
CREATE POLICY org_isolation ON public.policy_passages FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Grant permissions to connector role
GRANT SELECT, INSERT ON public.policy_passages TO step06_connector;
REVOKE TRUNCATE ON public.policy_passages FROM step06_connector;
REVOKE TRUNCATE ON public.policy_passages FROM neondb_owner;

-- -------------------------------------------------------
-- Add description_embedding to products
-- -------------------------------------------------------
-- Add vector column for product description embeddings
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS description_embedding vector(1024);

-- Enable RLS and force it on products (org_id filter already in place)
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;

-- Force RLS policy on products using app.tenant_id setting
DROP POLICY IF EXISTS org_isolation ON public.products;
CREATE POLICY org_isolation ON public.products FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Grant permissions to connector role
GRANT SELECT ON public.products TO step06_connector;
REVOKE TRUNCATE ON public.products FROM step06_connector;
REVOKE TRUNCATE ON public.products FROM neondb_owner;

-- -------------------------------------------------------
-- Done
-- -------------------------------------------------------
-- Run CREATE EXTENSION vector on both the shared database and the
-- dedicated-tier company's enterprise database before running migrations.
-- Apply with: npm run migrate (scripts/run-migrations.js applies to both
-- DATABASE_URL shared DB and STEP_7_DATABASE_URL_ENTERPRISE enterprise DB).