import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { member, organization, tenants } from "./db-schema";

export type Tier = "shared" | "enterprise";

export interface TenantContext {
  orgId: string;
  userId: string;
  role: string;
  tier: Tier;
  requestId: string;
}

export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

/**
 * Resolve tenant context from verified token on EVERY request.
 * Re-checks membership and role against D1 so removed/demoted users lose access immediately.
 */
export async function resolveTenantContext(
  env: { DB: any },
  userId: string,
  requestId: string
): Promise<TenantContext | null> {
  const db = drizzle(env.DB as any);

  // Fresh membership lookup — never trust cached session data
  const mem = await db
    .select({
      organizationId: member.organizationId,
      role: member.role,
    })
    .from(member)
    .where(eq(member.userId, userId))
    .limit(1);

  if (!mem[0]) {
    return null; // No membership → no access
  }

  const orgId = mem[0].organizationId;
  const role = mem[0].role || "member";

  // Look up tier from tenants table
  const tenantRow = await db
    .select({ tier: tenants.tier })
    .from(tenants)
    .where(eq(tenants.orgId, orgId))
    .limit(1);

  const tier: Tier = tenantRow[0]?.tier === "enterprise" ? "enterprise" : "shared";

  return { orgId, userId, role, tier, requestId };
}

/**
 * Build a tenant-scoped KV key: org:<orgId>:<parts...>
 */
export function tenantKey(ctx: TenantContext | TenantEnvelope, ...parts: string[]): string {
  const base = `org:${ctx.orgId}`;
  return parts.length > 0 ? `${base}:${parts.join(":")}` : base;
}

/**
 * Build a tenant-scoped Durable Object name: org:<orgId>:<suffix>
 */
export function tenantObjectName(ctx: TenantContext | TenantEnvelope, suffix: string): string {
  return `org:${ctx.orgId}:${suffix}`;
}

/**
 * Generate a new request ID for logging
 */
export function newRequestId(): string {
  return crypto.randomUUID();
}

/**
 * Log with tenant context (orgId + requestId)
 */
export function logWithContext(
  ctx: TenantContext | TenantEnvelope,
  level: "log" | "error",
  message: string,
  meta?: Record<string, any>
): void {
  const entry = {
    orgId: ctx.orgId,
    requestId: ctx.requestId,
    message,
    ...meta,
  };
  if (level === "error") {
    console.error(JSON.stringify(entry));
  } else {
    console.log(JSON.stringify(entry));
  }
}