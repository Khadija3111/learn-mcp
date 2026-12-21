import { Client } from "pg";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { tenants } from "./db-schema";
import { TenantContext, Tier } from "./tenant";

export interface TenantClient {
  client: Client;
  tier: Tier;
  orgId: string;
}

/**
 * Tenant router: returns the right pg Client for the company's tier.
 * Shared tier → HYPERDRIVE binding; Enterprise tier → HYPERDRIVE_ENTERPRISE binding.
 * No tool code knows which tier it's on.
 */
export class TenantRouter {
  private sharedConnectionString: string;
  private enterpriseConnectionString: string;

  constructor(env: { HYPERDRIVE: { connectionString: string }; HYPERDRIVE_ENTERPRISE: { connectionString: string } }) {
    this.sharedConnectionString = env.HYPERDRIVE.connectionString;
    this.enterpriseConnectionString = env.HYPERDRIVE_ENTERPRISE.connectionString;
  }

  /**
   * Get a pg Client for the given tenant context.
   * The caller must use this inside a transaction with forTenant (which sets app.tenant_id).
   */
  async getClient(ctx: TenantContext): Promise<TenantClient> {
    const connectionString = ctx.tier === "enterprise"
      ? this.enterpriseConnectionString
      : this.sharedConnectionString;

    const client = new Client({ connectionString });
    await client.connect();

    return { client, tier: ctx.tier, orgId: ctx.orgId };
  }

  /**
   * Look up tier for an orgId from D1 tenants table.
   * Used during tenant context resolution.
   */
  static async getTier(env: { DB: any }, orgId: string): Promise<Tier> {
    const db = drizzle(env.DB as any);
    const row = await db
      .select({ tier: tenants.tier })
      .from(tenants)
      .where(eq(tenants.orgId, orgId))
      .limit(1);
    return row[0]?.tier === "enterprise" ? "enterprise" : "shared";
  }
}

/**
 * forTenant wrapper that works with TenantRouter.
 * Opens client via router, begins transaction, sets app.tenant_id, runs callback, commits/rollbacks, closes.
 */
export async function forTenantWithRouter(
  router: TenantRouter,
  ctx: TenantContext,
  fn: (client: Client) => Promise<any>
): Promise<any> {
  const { client } = await router.getClient(ctx);

  client.on('error', (err) => {
    // Log only the code and message, never the connection string or full error object.
    console.error('pg client error', {
      code: (err as { code?: string }).code ?? 'unknown',
      message: err.message,
    });
  });

  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.orgId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rbErr) {
      console.error('ROLLBACK failed');
    }
    throw err;
  } finally {
    try {
      await client.end();
    } catch (e) {
      // ignore
    }
  }
}