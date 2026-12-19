-- Migration 0002: Add tenants table for multi-tenancy tier routing
-- Run on D1 (Better Auth database)

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL UNIQUE,
  tier TEXT NOT NULL CHECK (tier IN ('shared', 'enterprise')) DEFAULT 'shared',
  database_binding TEXT,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE INDEX IF NOT EXISTS idx_tenants_org_id ON tenants(org_id);

-- Trigger to update updated_at
CREATE TRIGGER IF NOT EXISTS update_tenants_updated_at
AFTER UPDATE ON tenants
BEGIN
  UPDATE tenants SET updated_at = (strftime('%s', 'now') * 1000) WHERE id = NEW.id;
END;