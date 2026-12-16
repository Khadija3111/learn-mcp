-- =====================================
-- Step 07: D1 Seed Data for Local Testing
-- This file is gitignored and used for local development seeding.
-- =====================================

-- Company A: Shared tier (using real org ID from remote D1)
INSERT OR IGNORE INTO organization (id, name, slug, createdAt, updatedAt)
VALUES (
  'gCdQFlzpENqSXHRFdTVoS4scUxJI5dK9',
  'Company company A Local',
  'company-a-local',
  (strftime('%s', 'now') * 1000),
  (strftime('%s', 'now') * 1000)
);

INSERT OR IGNORE INTO tenants (id, org_id, tier, database_binding, created_at, updated_at)
VALUES (
  'tenant_a_shared_local_001',
  'gCdQFlzpENqSXHRFdTVoS4scUxJI5dK9',
  'shared',
  'HYPERDRIVE',
  (strftime('%s', 'now') * 1000),
  (strftime('%s', 'now') * 1000)
);

-- Attach the primary signed-up user as admin
INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt, updatedAt)
VALUES (
  'mem_admin_a_local_001',
  'gCdQFlzpENqSXHRFdTVoS4scUxJI5dK9',
  'user_local_admin_a',
  'admin',
  (strftime('%s', 'now') * 1000),
  (strftime('%s', 'now') * 1000)
);

-- Company B: Enterprise tier
INSERT OR IGNORE INTO organization (id, name, slug, createdAt, updatedAt)
VALUES (
  'org_b_enterprise_001',
  'Company company B Local',
  'company-b-local',
  (strftime('%s', 'now') * 1000),
  (strftime('%s', 'now') * 1000)
);

INSERT OR IGNORE INTO tenants (id, org_id, tier, database_binding, created_at, updated_at)
VALUES (
  'tenant_b_enterprise_local_001',
  'org_b_enterprise_001',
  'enterprise',
  'HYPERDRIVE_ENTERPRISE',
  (strftime('%s', 'now') * 1000),
  (strftime('%s', 'now') * 1000)
);

-- Attach the primary signed-up user as admin
INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt, updatedAt)
VALUES (
  'mem_admin_b_local_001',
  'org_b_enterprise_001',
  'user_local_admin_b',
  'admin',
  (strftime('%s', 'now') * 1000),
  (strftime('%s', 'now') * 1000)
);
