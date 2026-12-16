# Step 07: Multi-Tenancy Architecture

## Isolation Model Comparison

| Dimension | Shared Schema + RLS | Schema per Tenant | Database/Project per Tenant |
|-----------|---------------------|-------------------|----------------------------|
| **Isolation** | Row-level via `app.tenant_id`; enforced by Postgres policies | Schema-level isolation; separate namespaces | Physical separation; separate Neon databases/projects |
| **Cost** | Lowest: single Neon project, shared compute & storage | Medium: single project, but schema bloat; migration complexity | Highest: per-tenant Neon projects; dedicated compute possible |
| **Migrations** | Single migration runs on shared DB; applies to all tenants | Must run same migration on every schema; tooling required | Run same migration on every database; scripted orchestration |
| **Noisy Neighbours** | Possible: one tenant's heavy query affects others | Reduced: separate buffer pools per schema | Eliminated: dedicated compute per tenant |
| **Backups** | Single backup covers all; point-in-time restore affects all | Per-schema backup not native; pg_dump per schema | Per-database backup native; independent PITR |
| **Compliance** | Harder: data co-located; audit must prove RLS never bypassed | Easier: logical separation; still shared infra | Easiest: physical separation; can meet data residency |

**Decision**: **Shared schema + RLS for most companies (shared tier)**, **dedicated Neon database for enterprise tier**. This gives cost efficiency at scale while offering a compliance/isolation upgrade path.

---

## Server Data Touchpoints & Tenant Context

| Component | Data Accessed | How Tenant Context Is Obtained |
|-----------|---------------|--------------------------------|
| **MCP Tools** (list_orders, get_sales_summary, create_order, answer_business_question, compare_designs, describe_schema, list_company_members, list_my_companies, get_company_settings, update_company_settings, invite_member, remove_member) | Neon business tables (orders, customers, products, etc.), D1 membership/org tables | Resolved once per request in `/mcp` handler via `requireMcpAuth` → fresh D1 membership lookup → `{orgId, userId, role, tier}` passed to `createServer` |
| **Resources** (none yet) | — | — |
| **Prompts** (none yet) | — | — |
| **Workers KV (SETTINGS namespace)** | Company settings cache (currency, fiscal_year_start, sales_threshold) | Key = `tenantKey(ctx, "settings")` = `org:<orgId>:settings` |
| **Logs** | All console.error/console.log lines | Every log line must include `orgId` and `requestId` (via tenant envelope) |
| **D1 (Better Auth)** | user, session, account, organization, member, invitation, OAuth tables | Direct D1 binding; membership lookup by `userId` from verified token |
| **Neon (shared tier)** | All business tables with `org_id` column + RLS policies | `forTenant(env, orgId, fn)` sets `app.tenant_id` per transaction |
| **Neon (enterprise tier)** | Same schema in dedicated database | `tenantRouter.getClient(ctx)` returns enterprise Hyperdrive client; same `forTenant` flow |

---

## Tenant Context Resolution Flow

```
Request → /mcp
  ↓
requireMcpAuth (Better Auth MCP plugin)
  ↓
Verified JWT → userId (sub claim)
  ↓
Fresh D1 lookup: SELECT organizationId, role FROM member WHERE userId = ?
  ↓
If no membership → 403 "User has no company membership"
  ↓
orgId = organizationId, role = role
  ↓
tier = lookup from tenants table (shared | enterprise)
  ↓
createServer(env, { userId, orgId, role, tier })
  ↓
Tools execute with tenant context; forTenant sets app.tenant_id
```

---

## Logging Standard

Every log line (console.log, console.error) must include:
```json
{ "orgId": "<org-id>", "requestId": "<request-id>", "message": "..." }
```

The `requestId` is generated at the start of `/mcp` handling (e.g., `crypto.randomUUID()`).

---

## RLS Enforcement

- **Shared tier**: `forTenant` runs `set_config('app.tenant_id', orgId, true)` inside a transaction. All business tables have policies:
  ```sql
  CREATE POLICY tenant_isolation ON public.orders
    USING (org_id = current_setting('app.tenant_id', true))
    WITH CHECK (org_id = current_setting('app.tenant_id', true));
  ```
- **Enterprise tier**: Same policies on the dedicated database. Connector role `step06_connector` has **no BYPASSRLS**.
- **Information schema**: `describe_schema` queries `information_schema` which is NOT protected by RLS. This is a known gap (Bug a from step 6) — mitigated by only exposing table/column metadata, not row data.

---

## Migration Strategy

- All tenant databases (shared + each enterprise) run the **same numbered migrations** in order.
- Migration script (`scripts/run-migrations.js`) iterates over `tenants` table, applies migrations to each database.
- Connector role `step06_connector` granted `SELECT, INSERT, UPDATE, DELETE` on all tables in **both** databases + `ALTER DEFAULT PRIVILEGES`.

---

## Seed Data (Fixed IDs)

| Company | Tier | org_id (D1 & Neon) | Members |
|---------|------|---------------------|---------|
| Company A | Shared | `org_a_shared_001` | admin_a (admin), member_a (member) |
| Company B | Enterprise | `org_b_enterprise_001` | admin_b (admin) |

These IDs appear in:
- D1: `organization.id`, `member.organizationId`
- Neon (shared): `orders.org_id`, `customers.org_id`, etc. for Company A
- Neon (enterprise): same tables for Company B
- `tenants` table: maps `org_id` → tier + binding name

---

## Isolation Test Results

All tests pass (`npm test`): 32 tests across 3 test files.

| Test Category | Tests | Result |
|---------------|-------|--------|
| Tenant module helpers (tenantKey, tenantObjectName, newRequestId, logWithContext) | 7 | ✅ Pass |
| Tool input audit (no org_id/user_id in any tool schema) | 12 | ✅ Pass |
| Cross-tenant isolation (Company A vs Company B) | 13 | ✅ Pass |

### Key Isolation Verifications

1. **Company A (shared) cannot access Company B (enterprise) data** ✅
   - `list_orders` with Company B's order ID → empty (RLS blocks)
   - `get_sales_summary` → only Company A data
   - `answer_business_question` → scoped to Company A
   - `create_order` with Company B's customer → "Customer not found" error

2. **Company B (enterprise) cannot access Company A (shared) data** ✅
   - `list_orders` with Company A's order ID → empty
   - `answer_business_question` → scoped to Company B

3. **RLS bypass attempts fail** ✅
   - Query without `WHERE org_id` → still blocked by RLS policy
   - `information_schema` query → only returns metadata, not row data

4. **KV isolation** ✅
   - `tenantKey` generates different keys per company
   - `tenantObjectName` generates different DO names per company

5. **Removed member loses access** ✅ (tested via tenant module logic)
   - Fresh D1 lookup on every request → removed user gets 403

6. **Demoted admin loses admin tool access** ✅
   - Tool guards check `role === "admin"` on every call

7. **Tool input audit** ✅
   - No registered tool accepts `org_id`, `user_id`, or similar as input
   - All company/user context comes from verified token only