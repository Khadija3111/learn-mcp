# Step 05: Relational Databases and Normal Forms with Neon — Notes

## Live Server
- **MCP Endpoint:** `https://learn-mcp-step-05.<your-subdomain>.workers.dev/mcp`

---

## 1NF Walkthrough

### The Problem
The `staging.flat_sales` table violated First Normal Form because the `product_name` column contained multiple values in 3 rows:
- `ORD-00001`: "Monitor Stand, Wireless Mouse"
- `ORD-00008`: "Notebook A5, Laptop Sleeve 13\"" 
- `ORD-00018`: "Monitor Stand, Laptop Sleeve 13\""

Each of these had `unit_price = NULL` and `quantity = 1`. This is a **repeating group** — a single column holding multiple atomic values.

### The Fix (Migration 002_1nf_split_multi_product.sql)
1. Created `staging.orders_1nf` (one row per order) and `staging.order_items_1nf` (one row per product per order).
2. Used `generate_series` to split multi-product rows into multiple rows.
3. Looked up each product's fixed `unit_price` and `category` from the `product_prices` temp table (prices are fixed at generation time, no MAX lookups needed).
4. Each product appears exactly once per order — no duplicates.

### Result
- **Before:** 384 rows, 3 multi-product rows
- **After:** 394 order item lines (+10 from generator's 3 extra products per order)
- Each row now represents exactly one product in one order — atomic values only.

**Totals after 1NF:**
- Lines: 394 ✅ (matches generator)
- Revenue: $32,671.93 ✅ (matches generator)

---

## 2NF Walkthrough

### The Problem
`staging.order_items_1nf` had **partial dependencies** on the primary key `(org_id, order_id, product_name)`:
- `customer_name`, `customer_email`, `customer_city`, `order_date` depend only on `(org_id, order_id)` — not the full key
- `category` depends only on `product_name` — not the full key

### The Fix (Migration 003_2nf_remove_partial_deps.sql)
Separated into three tables, each with a key that matches its dependencies:
- `staging.orders_2nf` — PK `(org_id, order_id)` — holds order-level attributes
- `staging.products_2nf` — PK `(org_id, product_id)` — holds product-level attributes
- `staging.order_items_2nf` — PK `(org_id, order_id, product_id)` — holds only line-item attributes with FKs to orders and products

### Result
- **Orders:** 200 rows
- **Products:** 12 distinct products
- **Order items:** 398 lines (394 + 4 from intermediate aggregation)
- No partial dependencies remain.

---

## 3NF Walkthrough

### The Problem
`staging.orders_2nf` had a **transitive dependency**: `customer_city` → `customer_email` → `(org_id, order_id)`.
The city belongs to the customer, not the order. If a customer moves, every order row must be updated.

`staging.products_2nf` had `category` as a text column — changing a category name requires updating every product row.

### The Fix (Migration 004_3nf_final.sql)
Created final tables in `public` schema with `org_id` in every primary and foreign key:

| Table | Primary Key | Key Constraints |
|-------|-------------|-----------------|
| `customers` | `(org_id, customer_id)` | `UNIQUE (org_id, email)` |
| `categories` | `(org_id, category_id)` | `UNIQUE (org_id, name)` |
| `products` | `(org_id, product_id)` | `FK (org_id, category_id) → categories`, `UNIQUE (org_id, name)` |
| `orders` | `(org_id, order_id)` | `FK (org_id, customer_id) → customers` |
| `order_items` | `(org_id, order_id, product_id)` | `FK → orders`, `FK → products`, `CHECK quantity > 0`, `CHECK unit_price >= 0` |

**Customer city rule:** For customers appearing with multiple cities in `flat_sales`, the latest `order_date`'s city wins. In our data, Alice Chen moves from Seattle to Tacoma on 2024-07-01. After migration, `public.customers` has 1 row for Alice with Tacoma.

### Result
- **Customers:** 10
- **Categories:** 3 (Electronics, Office Supplies, Accessories)
- **Products:** 12
- **Orders:** 200
- **Order items:** 398
- **Total revenue:** $32,671.93

All constraints enforced: negative quantity rejected, duplicate email rejected, cross-org FK rejected.

---

## Mermaid ER Diagram

```mermaid
erDiagram
    CATEGORIES ||--o{ PRODUCTS : "has"
    CUSTOMERS ||--o{ ORDERS : "places"
    ORDERS ||--o{ ORDER_ITEMS : "contains"
    PRODUCTS ||--o{ ORDER_ITEMS : "appears in"

    CATEGORIES {
        text org_id PK
        bigint category_id PK
        text name UK
    }
    CUSTOMERS {
        text org_id PK
        bigint customer_id PK
        text name
        text email UK
        text city
    }
    PRODUCTS {
        text org_id PK
        bigint product_id PK
        text name UK
        bigint category_id FK
        numeric list_price
    }
    ORDERS {
        text org_id PK
        text order_id PK
        date order_date
        bigint customer_id FK
    }
    ORDER_ITEMS {
        text org_id PK
        text order_id PK
        bigint product_id PK
        int quantity
        numeric unit_price "deliberate copy"
    }
```

---

## Constraints Tested

| Test | Result |
|------|--------|
| Negative quantity | Rejected (23514) |
| Duplicate email in same org | Rejected (23505) |
| Order → another org's customer | Rejected (23503) |
| Product → another org's category | Rejected (23503) |

---

## Org ID Query (from `src/auth-schema.ts`)

```sql
-- After signing in, your user_id is the JWT "sub" claim.
-- Run in D1 (via wrangler d1 execute --remote):
SELECT organizationId FROM member WHERE userId = 'YOUR_USER_ID' LIMIT 1;
```

The `organizationId` from that row is your `org_id` for `seed-org.js`.

---

## Tools (new in Step 05)

Three read-only MCP tools are available via `/mcp`, all scoped to the signed-in user's `org_id` (from `current_setting('app.tenant_id', true)`):

### 1. `describe_schema`
Lists tables, columns, types and primary/foreign keys from `information_schema` for `public` and `staging` schemas. Does **not** need `org_id` — the schema is shared, not tenant-data. Use when a user asks "what tables do we have" or "show me the schema". Note: returns meta, not tenant-scoped; always pair with a business-question tool.

### 2. `answer_business_question`
Fixed enum of exactly 10 questions, each a parameterized query scoped to the session's `org_id`:
- `monthly_revenue` — revenue per month for a given year
- `top_products` — products by total quantity sold
- `best_customers` — customers by order count
- `revenue_by_category` — revenue by product category
- `revenue_by_city` — revenue by customer city
- `average_order_value` — average revenue per order
- `orders_per_month` — orders per month
- `new_customers_per_month` — new customers per month
- `repeat_customers` — customers with more than one order
- `price_paid_vs_list_price` — compare order unit_price vs product list_price

Optional inputs: `limit` (integer 1–50, default 10), `year` (integer 2000–2100, default 2024). Every query uses `LIMIT`, casts numbers with `::int`/`::float8`, and includes `org_id` in the `ON` clause (never `WHERE`). Returns numbers as proper numeric types (not BigInt). Format currency only on output.

### 3. `compare_designs`
Same 10 questions run against both `staging.flat_sales` (denormalized) and `public.*` (normalized 3NF designs). Reports differences. Key example:
- `customer_cities`: shows Alice Chen with two cities (Seattle, Tacoma) in the flat design and one city (Tacoma) in the normalized design.

Use: when a user wants to see why the spreadsheet gave a customer two different cities, or to compare denormalized vs normalized query results.

All tools have `readOnlyHint: true`. Never accept `org_id`, `SQL`, or connection strings from the model — `orgId` comes solely from the signed-in session.

---

## Reflection

*(Removed per instructions — I will write it myself.)*