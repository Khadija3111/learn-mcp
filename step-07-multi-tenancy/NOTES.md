# Step 07: Multi-Tenancy - Notes

## Live /mcp URL
```
https://learn-mcp-step-07.khadija3111.workers.dev/mcp
```

## Deployment Steps

1. **Set secrets** (run once):
```bash
npx wrangler secret put BETTER_AUTH_SECRET
# Enter your generated secret (openssl rand -base64 32)
```

2. **Deploy**:
```bash
npm run deploy
```

3. **Verify bindings** in Cloudflare Dashboard:
- Workers → learn-mcp-step-07 → Settings → Bindings
- D1: `DB` → learn-mcp-step-07 (c4f861e2-5769-4d19-a20a-51ffcb49729c)
- Hyperdrive: `HYPERDRIVE` (797356bd593d4cc4b86fa125733bc913)
- Hyperdrive: `HYPERDRIVE_ENTERPRISE` (3c86a8d80bb240cc81061e09f9251eaa)
- KV: `SETTINGS` (64ca2a712a2e407c975b914a152e90e6)

4. **Run migrations** on both Neon databases:
```bash
npm run migrate
```

5. **Seed data** (Company A shared, Company B enterprise):
```bash
npm run seed
```

6. **Seed D1** (Better Auth + tenants table + fixed companies):
```bash
# Run the seed file (creates orgs + tenants table entries)
npx wrangler d1 execute learn-mcp-step-07 --remote --file=./scripts/seed-d1.sql
```

7. **Attach signed-up users to fixed org IDs**:
```bash
# 1. Have these 3 users sign up via OAuth first:
#    - admin_a@example.com
#    - member_a@example.com
#    - admin_b@example.com

# 2. Look up their user IDs:
npx wrangler d1 execute learn-mcp-step-07 --remote --command="SELECT id, email FROM user;"

# 3. Edit scripts/seed-d1.sql and replace PLACEHOLDER_USER_ID_* with actual IDs

# 4. Run seed-d1.sql again to attach users:
npx wrangler d1 execute learn-mcp-step-07 --remote --file=./scripts/seed-d1.sql

# 5. Verify:
npx wrangler d1 execute learn-mcp-step-07 --remote --command="SELECT m.organizationId, m.userId, m.role, u.email FROM member m JOIN user u ON u.id = m.userId;"
```

## Test Accounts to Create

| Company | Tier | Email | Role |
|---------|------|-------|------|
| Company A | Shared | admin_a@example.com | admin |
| Company A | Shared | member_a@example.com | member |
| Company B | Enterprise | admin_b@example.com | admin |

## Copy-Paste Test Prompts

### As Company A Admin (admin_a@example.com)
```
List my companies
```
Expected: Shows Company A (shared) and Company B (enterprise)

```
List orders
```
Expected: Shows Company A's orders only

```
Get sales summary grouped by month
```
Expected: Company A's monthly revenue

```
Update company settings with currency EUR
```
Expected: Success (admin can update)

### As Company A Member (member_a@example.com)
```
Update company settings with currency GBP
```
Expected: 403 Forbidden - only admins can update

```
List company members
```
Expected: 403 Forbidden - only admins can list members

### As Company B Admin (admin_b@example.com)
```
List orders
```
Expected: Shows Company B's orders only (from enterprise DB)

```
Answer business question: monthly_revenue
```
Expected: Company B's monthly revenue

### Cross-Tenant Isolation Tests

**As Company A, ask for Company B's order:**
```
List orders with orderId ORD-00001
```
(Assuming ORD-00001 is Company B's order)
Expected: Empty result (RLS blocks)

**As Company A, try to create order with Company B's customer:**
```
Create order with customerId cust-1 (Company B's customer)
```
Expected: "Customer or product not found" error

**Switch company:**
```
Reconnect with Company B credentials
```
Expected: Now sees Company B's data

**After removal test:**
1. As Company A admin: `Remove member member_a@example.com`
2. As member_a: `List orders`
Expected: 403 Forbidden - no company membership

## Database Verification

Check which database a query hit:
```sql
-- In any tool, the log will show:
{"orgId":"org_a_shared_001","requestId":"...","message":"MCP request authorized","tier":"shared"}
```
Or query `current_database()` in Neon console to confirm shared vs enterprise DB.

## Reflection

### What I learned
In a multi-tenant server, the company must come from the verified token and never from tool input, and every request re-checks that the user is still a member with the right role. I also learned that row-level security only protects data that is tagged with the right org_id, so wrong tags mean the wrong company sees the data.

### What was hard and how I got past it
Sign-in kept failing with a 500 error and my AI said it was fixed several times without real proof. I got past it by reading the wrangler tail logs, which showed the real cause was a NOT NULL column in the oauthClient table, and by comparing my working step 6 with step 7. Later, Company A saw Company B's orders, and checking the org_id in the database showed it was a seed mistake and not a real leak.

### What I will learn next on my own
I want to learn how to close a company safely and delete its data across both D1 and Neon, and how per-company single sign-on works.