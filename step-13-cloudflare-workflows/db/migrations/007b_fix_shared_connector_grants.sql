-- 008_fix_shared_connector_grants.sql
-- Step 8: Fix connector role grants on shared database (ep-purple-thunder-be0r6x9v)
-- The connector role was created in the enterprise Neon project (ep-aged-rain-beyjt14m)
-- but the shared database is on a different project, so grants don't apply there.
-- This migration creates the connector role and grants on the shared database.
-- Run as owner (neondb_owner) on the shared database ONLY.

-- Create connector role if it doesn't exist (on shared database)
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'step06_connector') THEN
    CREATE ROLE step06_connector NOINHERIT LOGIN;
  END IF;
END
$$;

-- Grant connect privilege on the shared database
GRANT CONNECT ON DATABASE neondb TO step06_connector;

-- Grant permissions on new semantic search tables (policy_documents, policy_passages)
-- These grants were in 007_semantic_search.sql but only took effect on enterprise project
GRANT SELECT, INSERT, UPDATE ON public.policy_documents TO step06_connector;
REVOKE TRUNCATE ON public.policy_documents FROM step06_connector;
REVOKE TRUNCATE ON public.policy_documents FROM neondb_owner;

GRANT SELECT, INSERT ON public.policy_passages TO step06_connector;
REVOKE TRUNCATE ON public.policy_passages FROM step06_connector;
REVOKE TRUNCATE ON public.policy_passages FROM neondb_owner;

-- Grant permissions on products (description_embedding added in 007)
-- Ensure connector has SELECT on products with the new column
GRANT SELECT ON public.products TO step06_connector;
REVOKE TRUNCATE ON public.products FROM step06_connector;
REVOKE TRUNCATE ON public.products FROM neondb_owner;