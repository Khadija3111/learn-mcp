-- 000_create_connector_role.sql
-- Create the connector role used by Hyperdrive / step-06 / step-07
-- Run as owner (neondb_owner) before any GRANT/REVOKE to step06_connector
-- PASSWORD MUST BE SET MANUALLY: ALTER ROLE step06_connector WITH PASSWORD 'your-secure-password';

-- Create role if it doesn't exist
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'step06_connector') THEN
    CREATE ROLE step06_connector NOINHERIT LOGIN;
  END IF;
END
$$;

-- Grant connect privilege on the database
GRANT CONNECT ON DATABASE neondb TO step06_connector;