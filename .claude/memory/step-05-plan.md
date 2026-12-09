---
name: step-05-implementation-plan
description: Detailed implementation plan for Step 05: Neon Postgres, Normal Forms, and Read-Only Tools
metadata:
  type: project
---

# Step 05: Relational Databases and Normal Forms with Neon — Implementation Plan

This follows the README's 7 build prompts. Each phase maps to a README prompt with additional constraints. There are 6 checkpoints — don't move on until each one passes.

## Decisions (already made, don't revisit)

| Item | Choice |
|------|--------|
| Worker driver | `@neondatabase/serverless`, `neon(url)` HTTP mode |
| Migration and seed scripts | Node scripts using `pg` (dev dependency), run from your machine only |
| Neon branches | `main` (empty forever), `step-05` (from main), `dev` (from step-05) |
| Worker connection | A read-only role (`mcp_readonly`), pooled string, as secret `DATABASE_URL` |
| Migrations and seed | Owner role, direct string, as `MIGRATE_DATABASE_URL` in `.dev.vars` |
| Tenant column | `org_id TEXT` in every table, including staging |
| Money | `NUMERIC(12,2)` |
| Auth | D1 and `list_company_members` stay. Only KV notes tools and the NOTES binding go. |
| Git | Claude never commits. You commit in GitHub Desktop. |

**Your default Neon branch may be called `production` instead of `main`. Use whatever the root branch is called.**

---

## Target Structure

```
step-05-relational-databases/
├── README.md                 # bootcamp's own, do NOT change
├── NOTES.md                  # live /mcp URL first, walkthrough, ER diagram, 3-line reflection last
├── claude.png / chatgpt.png
├── .dev.vars.example         # fake values only
├── .gitignore                # .dev.vars, .wrangler, node_modules
├── package.json              # + @neondatabase/serverless, pg (dev), migrate + seed scripts
├── wrangler.jsonc            # Worker name learn-mcp-step-05, D1 binding UNCHANGED, no kv_namespaces
├── drizzle/                  # D1 auth migrations, untouched
├── db/migrations/            # Postgres only
├── scripts/                  # run-migrations.js, seed-org.js, generate-sales.js
└── src/                      # auth-schema.ts, index.ts, bad-tool-design.ts
```

**D1 trap:** don't let Claude create a new D1 database. Rename only the Worker. Keep step 4's D1 `database_name` and `database_id` in the binding so your users and organizations still exist.

---

## Rules for This Step (paste first in the thread)

> Never print or commit connection strings or secrets. Before any command that touches a database, show me the host and branch it will hit. Explain every SQL statement and let me predict the result before you run it. Never accept SQL or an org_id from the model in any tool. Don't run git commit or push. Tell me which files you touched after each change.

---

## Phase 1 (README prompt 1): Copy and Clean

**Paste prompt 1, then add:**

> Also remove the KV NOTES binding and only the KV notes tools. Keep D1 and list_company_members. Keep the existing D1 database_name and database_id in the binding. Make sure bad-tool-design.ts and the vitest tests don't reference the deleted notes code. Run wrangler types, then build.

**Before moving on, run `node -v`. It must be 20.6 or newer (needed for `--env-file`).**

### ✅ Checkpoint 1: Clean Base

- [ ] Build and typecheck pass, and `grep -r NOTES src` finds nothing
- [ ] `wrangler dev` starts and `/mcp` responds
- [ ] The D1 binding still has step 4's database name and id
- [ ] GitHub Desktop shows no `.dev.vars` or `node_modules`

---

## Phase 2 (README prompts 2 and 3): Neon and the Runner

**You do this in the Neon console, in this order:**

1. Create the project.
2. In the SQL Editor on `main`, create the read-only role (use a password you save in a password manager):

```sql
CREATE ROLE mcp_readonly LOGIN PASSWORD '<password>';
GRANT pg_read_all_data TO mcp_readonly;
ALTER ROLE mcp_readonly SET statement_timeout = '5s';
```

> Create it with SQL, not the console's role button. Console-created roles can be members of `neon_superuser`, which can write. This isn't a migration, so the password never goes into git.

3. Create branch `step-05` from `main`, then `dev` from `step-05`. Both inherit the role.
4. From `dev`, copy the direct owner string (`MIGRATE_DATABASE_URL`) and the pooled string (host contains `-pooler`). For `DATABASE_URL`, take the pooled string and swap in `mcp_readonly` and its password.

**Paste prompts 2 and 3, then add:**

> Use `@neondatabase/serverless` with `neon()` HTTP mode in the Worker, and `pg` as a devDependency for scripts only. Read the package README for the current call syntax (I believe v1 uses `sql.query(text, params)`) and tell me what you find. The migration runner must: create `schema_migrations` first, use one client with a real transaction per file, print host/database/current_user before applying anything, call `pool.end()`, read env from `node --env-file=.dev.vars`, be forward-only (no down, no reset), and be the only thing that inserts into `schema_migrations`. `DATABASE_URL` (readonly, pooled) is for the Worker; `MIGRATE_DATABASE_URL` (owner, direct) is for scripts.

### ✅ Checkpoint 2: Connection Works

- [ ] A throwaway `000_test.sql` (`SELECT 1;`) applies once and is skipped on the second run. Delete it and its `schema_migrations` row afterwards.
- [ ] The runner prints the dev host
- [ ] Connected as `mcp_readonly`, `SHOW statement_timeout;` says `5s`. If it doesn't, run the `ALTER ROLE` again on `dev` and later on `step-05`.
- [ ] A write as `mcp_readonly` fails (for example `CREATE TABLE x(i int);`). If it succeeds, the role is wrong. Stop and fix it.
- [ ] A test `select 1` through `neon()` works under `wrangler dev`

---

## Phase 3 (README prompt 4): Staging Data

**Paste prompt 4, then add:**

> Before writing the migration, show me the data plan. Columns: `row_id` (identity), `org_id`, `order_id`, `order_date`, `customer_name`, `customer_email`, `customer_city`, `product_name`, `category`, `unit_price NUMERIC(12,2)`, `quantity INT`. `org_id = 'demo'`. A year of realistic orders, customers repeating across orders. Exactly 3 rows list two products in `product_name` (like 'Mouse, Keyboard') with quantity 1 and unit_price NULL; the 1NF migration will split them and look up prices from the same products' other rows. Use a generator script in `scripts/` that prints expected totals (orders, lines after splitting, total revenue after splitting, distinct customers) so I can check every later step against them. Run on `dev` only.

### ✅ Checkpoint 3: Staging is Right

- [ ] Row count in `staging.flat_sales` matches the generator's output
- [ ] The 3 multi-product rows exist
- [ ] You've seen the update, insert and delete anomalies and can explain each in your own words (they go in NOTES.md)
- [ ] The anomaly demos didn't leave the data changed (use a transaction and roll back)

---

## Phase 4 (README prompt 5): Normalize

**Paste prompt 5, then add:**

> `org_id` must be in every table and key from the first migration. Use one migration per form: `002_1nf` (split multi-value cells, intermediate tables in the staging schema), `003_2nf` (orders, products, order lines separated), `004_3nf` (final tables in public: customers, categories, products, orders, order_items). Final keys: `PRIMARY KEY (org_id, x_id)` everywhere, composite foreign keys that include `org_id`, `UNIQUE (org_id, email)` on customers, `UNIQUE (org_id, name)` on categories, `CHECK quantity > 0` and `prices >= 0`, `NOT NULL` by default. `order_items.unit_price` is the deliberate copy. The seed script (`scripts/seed-org.js`) takes my org_id as an argument, copies the demo company's normalized rows AND its `staging.flat_sales` rows into that org, and is safe to run twice. To find my org_id, read `src/auth-schema.ts` and give me the exact D1 query. After each migration, run the data check for that stage.

> Don't edit a migration once it has been applied anywhere except dev. If a migration on dev is wrong, fix the file, use Neon's Reset from parent on dev, and re-run everything.

### ✅ Checkpoint 4: Normalized Data is Correct

- [ ] Counts match the generator (1NF lines, orders, customers, products)
- [ ] `SUM(quantity * unit_price)` in `order_items` = the expected total, for demo and for your org after the seed
- [ ] Each of these fails when you try it (do each in a transaction and roll back): negative quantity; duplicate email in the same org; an order pointing at another org's customer; a product pointing at another org's category
- [ ] Running the seed script twice leaves the same counts

---

## Phase 5 (README prompt 6): Tools

**Paste prompt 6, then add:**

> Worker uses `env.DATABASE_URL` (the readonly role). `orgId` comes only from the signed-in session, the same way step 4 gets it, and is never a tool input. Validate inputs with zod; every query has a LIMIT; every join includes `org_id` in the ON clause. Return numbers as proper numbers (cast in SQL) or formatted strings, since BigInt breaks JSON.stringify. `describe_schema` reads information_schema (columns, key_column_usage, table_constraints) and needs no org_id. `answer_business_question` has an enum of ten: `monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `revenue_by_city`, `average_order_value`, `orders_per_month`, `new_customers_per_month`, `repeat_customers`, `price_paid_vs_list_price`. `compare_designs` has an enum of: `customer_cities`, `total_revenue`, `product_name_variants`, each run against `staging.flat_sales` and the normalized tables. All three set `readOnlyHint: true`, with descriptions that say when to use them.

### ✅ Checkpoint 5: Tools Work Locally

- [ ] Run `wrangler dev` and call all three tools in the MCP Inspector
- [ ] `describe_schema` actually lists the tables (this proves the read-only role can see them)
- [ ] `monthly_revenue` for the year adds up to the expected total
- [ ] `compare_designs` with `customer_cities` shows a customer with two cities in the flat design and one in the normalized design
- [ ] A bad enum value or a huge limit is rejected cleanly

---

## Phase 6: NOTES.md

Ask Claude to write the 1NF, 2NF and 3NF walkthrough, the three anomalies, the reason for the deliberate `unit_price` copy and the Mermaid ER diagram. The live `/mcp` URL goes at the top once you've deployed. The 3-line reflection at the end must be your words.

---

## Phase 7 (README prompt 7): Deploy and Test

**Fresh test. Run all migrations on step-05 (it's still empty). Watch for any failure.**

```bash
MIGRATE_DATABASE_URL=<step-05 direct string> npm run migrate
```

Running it from your shell overrides `.dev.vars`, and the runner prints the host so you can confirm it's step-05. A clean run here is your "migrations run cleanly on a fresh branch" proof.

On step-05, check `SHOW statement_timeout;` as `mcp_readonly` again (see Checkpoint 2).

Set secrets on the new Worker. They don't copy from step 4. Get the names with `wrangler secret list --name learn-mcp-step-04`. Then `wrangler secret put` each one, plus `DATABASE_URL` (readonly, pooled, step-05 host).

`wrangler deploy` once to get the Worker URL. Put that URL into the auth base URL and any trusted-origin or redirect settings step 4 used, then deploy again.

Seed your org on step-05 (shell override, same as step 1 but running `scripts/seed-org.js` with your org_id).

Add the new `/mcp` URL as a connector in Claude (do ChatGPT last), and sign in again on the new origin.

Run the README's test prompts: explain the schema, three business questions, why the spreadsheet gave a customer two different cities.

Save `claude.png` and `chatgpt.png`, with private details cropped.

### ✅ Checkpoint 6: Ready to Submit

- [ ] The deployed server uses the step-05 host and mcp_readonly
- [ ] Sign-in works, with no consent loop
- [ ] Claude explains the schema and answers a question with numbers matching your totals
- [ ] ChatGPT does the same
- [ ] GitHub Desktop shows no secrets or .dev.vars
- [ ] NOTES.md is complete, screenshots are committed, tag step-05-done is pushed, form submitted

---

## If Something Breaks

| Problem | Fix |
|---------|-----|
| Migration wrong on dev | Fix the file, Reset from parent on dev, re-run. |
| describe_schema is empty | The role is missing `pg_read_all_data`. Re-run the grant on that branch. |
| First call times out | Neon waking up, so retry once. |
| Can't sign in after deploy | The auth secrets or base URL aren't set on the new Worker. |
| Wrong data in production | `DATABASE_URL` points at the wrong branch host. |