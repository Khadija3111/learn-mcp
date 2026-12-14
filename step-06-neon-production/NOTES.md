# /mcp URL

The live MCP endpoint for this step is: `https://learn-mcp-step-06.colearnmcp2026.workers.dev/mcp`

# create_order MAX+1 limit

The create_order handler uses ON CONFLICT with a retry counter to prevent order ID collisions. The maximum number of retries before giving up is 5. After 5 failed attempts, the function returns an error. The order ID format is `ORD-XXXXX` where XXXXX is a 5-digit number. The collision handling was tested with 5 concurrent create_order calls and all succeeded with distinct order IDs.

# Reflection lines (DRAFT)

1. The RLS implementation using `set_config('app.tenant_id', org_id, true)` combined with `USING` and `WITH CHECK` policies on all 11 tables is the core tenancy mechanism. Every read/write goes through `forTenant()` in `src/db.ts` which sets the tenant context per transaction. I learned that the connector role (`step06_connector`) must NOT have `BYPASSRLS` - this is the guard that enforces row-level security. The fixture data must have different row counts between `matrix_org_a` and `matrix_org_b` for all 11 tables, and each must have unique marker rows (`MARKER_A_<table>` / `MARKER_B_<table>`) that are invisible across org boundaries.

2. The three-bug planting exercise revealed that cross-org INSERT/UPDATE/DELETE must fail with exactly error code `42501` (RLS violation), not some other error code like `22P02` (FK violation) or `42P08` (type mismatch). The fix required ensuring: (a) real customer/product IDs are used so FK constraints don't fire before RLS checks, (b) explicit `CAST($1 AS TEXT)` / `CAST($3 AS BIGINT)` for parameter types matching the DB schema, and (c) the `forTenant()` helper must wrap all database operations - queries outside `forTenant` are positive controls that must catch violations.

3. Phase 6 data matrix: all 11 RLS tables (`public.categories`, `public.customers`, `public.products`, `public.orders`, `public.order_items`, `staging.flat_sales`, `staging.orders_1nf`, `staging.orders_2nf`, `staging.order_items_1nf`, `staging.order_items_2nf`, `staging.products_2nf`) must have different row counts between `matrix_org_a` and `matrix_org_b`. The fixture JSON must be generated from actual DB queries (`scripts/print-matrix-counts.ts`), never hand-typed. The `scripts/data-matrix.ts` script running as `step06_connector` validates the matrix: guard checks (correct user, BYPASSRLS=false), marker invisibility across orgs, no-tenant = 0 rows, cross-org INSERT fails with 42501, same-org INSERT succeeds then rolls back.

# Other notes

- Hyperdrive query caching is disabled for all database operations to ensure consistent RLS behavior
- The `step06_connector` role has no `BYPASSRLS` privilege - all access goes through `forTenant()` with `set_config('app.tenant_id', ...)`
- TRUNCATE privilege exists for both `neondb_owner` and `step06_connector`
- Better Auth organization plugin handles company (tenant) creation and membership
- D1 database (`learn-mcp-step-06`) is used for Better Auth state only; the business data lives in Neon
- All database writes must go to `ep-billowing-breeze-bedjgiz3.c-9.us-east-2.aws.neon.tech` (dev)
- The `.dev.vars` file is ignored by the runtime - secrets should be put in Cloudflare Wrangler instead