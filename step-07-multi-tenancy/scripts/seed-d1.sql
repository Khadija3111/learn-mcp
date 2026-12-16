-- =====================================
-- Step 07: D1 Seed Data for Multi-Tenancy (Template with placeholders)
-- Run on D1 database: wrangler d1 execute learn-mcp-step-07 --remote --file=./scripts/seed-d1.sql
-- For local/personal seeding with real IDs, use seed-local.sql (gitignored)
-- =====================================

INSERT OR IGNORE INTO organization (id, name, slug, createdAt, updatedAt)
VALUES (
  'org_placeholder_id_001',
  'Company Placeholder',
  'company-placeholder',
  (strftime('%s', 'now') * 1000),
  (strftime('%s', 'now') * 1000)
);

INSERT OR IGNORE INTO tenants (id, org_id, tier, database_binding, created_at, updated_at)
VALUES (
  'tenant_shared_001',
  'org_placeholder_id_001',
  'shared',
  'HYPERDRIVE',
  (strftime('%s', 'now') * 1000),
  (strftime('%s', 'now') * 1000)
);

INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt, updatedAt)
VALUES (
  'mem_admin_001',
  'org_placeholder_id_001',
  'user_placeholder_id_001',
  'admin',
  (strftime('%s', 'now') * 1000),
  (strftime('%s', 'now') * 1000)
);
