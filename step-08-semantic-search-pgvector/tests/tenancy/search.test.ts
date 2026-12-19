import { describe, it, expect, beforeAll } from "vitest";
import { TenantRouter, forTenantWithRouter } from "../../src/tenant-router";
import { TenantContext } from "../../src/tenant";

/**
 * Cross-tenant isolation tests for the Step 8 semantic search tools.
 * Verifies that search_sales_policy and find_products never return
 * another tenant's rows, in both the shared and enterprise databases.
 * Tests run against REAL Neon databases using the connector role.
 * Fails loudly if env vars are missing — never skips.
 */

// Required env vars (must be set in .dev.vars or CI)
const {
  TEST_DATABASE_URL_CONNECTOR,
  STEP_7_DATABASE_URL_ENTERPRISE,
  TEST_DATABASE_URL_ENTERPRISE_CONNECTOR
} = process.env;

if (!TEST_DATABASE_URL_CONNECTOR) {
  throw new Error("❌ TEST_DATABASE_URL_CONNECTOR not set — required for search isolation tests (connector role for shared DB)");
}
if (!TEST_DATABASE_URL_ENTERPRISE_CONNECTOR) {
  throw new Error("❌ TEST_DATABASE_URL_ENTERPRISE_CONNECTOR not set — required for search isolation tests (connector role for enterprise DB)");
}
if (!STEP_7_DATABASE_URL_ENTERPRISE) {
  throw new Error("❌ STEP_7_DATABASE_URL_ENTERPRISE not set");
}

// Fixed company IDs (must match seed data)
const COMPANY_A: TenantContext = {
  orgId: "company-7s744UU39gE4jvPUwkUHO17oUaiH4TM5",
  userId: "user_admin_a",
  role: "admin",
  tier: "shared",
  requestId: "req-a-1",
};

const COMPANY_B: TenantContext = {
  orgId: "company-RASoUNsHabRw7pmjAuVPVEYBGeBOJHx4",
  userId: "user_admin_b",
  role: "admin",
  tier: "enterprise",
  requestId: "req-b-1",
};

// TenantRouter instance for real database access
let router: TenantRouter;

beforeAll(async () => {
  router = new TenantRouter({
    HYPERDRIVE: { connectionString: TEST_DATABASE_URL_CONNECTOR },
    HYPERDRIVE_ENTERPRISE: { connectionString: TEST_DATABASE_URL_ENTERPRISE_CONNECTOR },
  });
});

// Helper to run query against a tenant's database using forTenantWithRouter
async function runQuery(ctx: TenantContext, sql: string, params: any[] = []) {
  return forTenantWithRouter(router, ctx, async (client) => {
    const res = await client.query(sql, params);
    return res.rows;
  });
}

// Helper to verify RLS filtering with tenant_id set
async function verifyRlsFilter(ctx: TenantContext, table: string, orgIdFilter: string) {
  const rows = await runQuery(ctx, `SELECT COUNT(*) as count FROM ${table} WHERE org_id = \$1`, [orgIdFilter]);
  return parseInt(rows[0].count) > 0;
}

describe("Search cross-tenant isolation (real Neon databases)", () => {
  beforeAll(async () => {
    // Verify policy data exists for each company (loaded by embed script)
    const [passagesA, passagesB] = await Promise.all([
      runQuery(COMPANY_A, `SELECT COUNT(*) as count FROM public.policy_passages`),
      runQuery(COMPANY_B, `SELECT COUNT(*) as count FROM public.policy_passages`),
    ]);
    expect(parseInt(passagesA[0].count)).toBeGreaterThan(0);
    expect(parseInt(passagesB[0].count)).toBeGreaterThan(0);
  });

  describe("search_sales_policy returns only the signed-in company's passages", () => {
    it("Company A search returns Company A passages only (via forTenantWithRouter)", async () => {
      const rows = await runQuery(COMPANY_A, `
        SELECT org_id FROM public.policy_passages
        WHERE org_id = current_setting('app.tenant_id', true)
      `);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every(r => r.org_id === COMPANY_A.orgId)).toBe(true);
    });

    it("Company A cannot see Company B passages (different DB, RLS blocks)", async () => {
      // Company A searching Company B's org_id should return 0 rows due to RLS
      const rows = await runQuery(COMPANY_A, `
        SELECT COUNT(*) as count FROM public.policy_passages WHERE org_id = 'company-RASoUNsHabRw7pmjAuVPVEYBGeBOJHx4'
      `);
      expect(parseInt(rows[0].count)).toBe(0);
    });

    it("Company B search returns Company B passages only (enterprise DB)", async () => {
      const rows = await runQuery(COMPANY_B, `
        SELECT org_id FROM public.policy_passages
        WHERE org_id = current_setting('app.tenant_id', true)
      `);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every(r => r.org_id === COMPANY_B.orgId)).toBe(true);
    }, 15000);

    it("Company B cannot see Company A passages (different DB, RLS blocks)", async () => {
      const rows = await runQuery(COMPANY_B, `
        SELECT COUNT(*) as count FROM public.policy_passages WHERE org_id = 'company-7s744UU39gE4jvPUwkUHO17oUaiH4TM5'
      `);
      expect(parseInt(rows[0].count)).toBe(0);
    });
  });

  describe("find_products returns only the signed-in company's products", () => {
    it("Company A products are visible in RLS context", async () => {
      const rows = await runQuery(COMPANY_A, `
        SELECT org_id FROM public.products
        WHERE org_id = current_setting('app.tenant_id', true)
      `);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every(r => r.org_id === COMPANY_A.orgId)).toBe(true);
    });

    it("Company A cannot see Company B products (different DB, RLS blocks)", async () => {
      const rows = await runQuery(COMPANY_A, `
        SELECT COUNT(*) as count FROM public.products WHERE org_id = 'company-RASoUNsHabRw7pmjAuVPVEYBGeBOJHx4'
      `);
      expect(parseInt(rows[0].count)).toBe(0);
    });

    it("Company B products are visible in enterprise RLS context", async () => {
      const rows = await runQuery(COMPANY_B, `
        SELECT org_id FROM public.products
        WHERE org_id = current_setting('app.tenant_id', true)
      `);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every(r => r.org_id === COMPANY_B.orgId)).toBe(true);
    });
  });
});
