https://learn-mcp-step-12.colearnmcp2026.workers.dev/mcp

# Step 12: Background Work with Queues — Notes

## What was built

- **`bulk_import_orders` tool** (`src/order-imports.ts`, registered in `src/index.ts`): accepts CSV text with the exact header `customer_id,order_date,product_id,quantity`, rejects inputs over **500 data rows** or **100 KB (102,400 bytes)** before touching Neon or the queue, records a new import and all pending rows in Neon in one tenant-scoped transaction, splits the rows into batches of 50, sends each batch to the `order-imports` queue wrapped in the step 7 tenant envelope (`orgId`, `userId`, `requestId`), and returns the import ID immediately. It is a write tool (rate-limited like `create_order`). If enqueueing fails, the import and pending rows are marked failed with a reason.
- **Message shape**: `{ orgId, userId, requestId, importId, batchIndex, rows: [{ rowNumber, customerId, orderDate, productId, quantity, rowError? }] }`. `orgId` and `userId` always come from the verified MCP request, never from tool input. Row numbers start at 2 (the first data row after the header).
- **Queue consumer** (`queue()` in `src/index.ts` -> `handleOrderImportQueueBatch`): validates each message shape, reads the tenant envelope, re-checks in D1 that the user is still a member of that company with an allowed role (**`admin` or `member`**, the same roles `create_order` allows), and opens a transaction through the step 7 tenant router (`forTenantWithRouter`) so `app.tenant_id` and Postgres RLS apply.
  - If the user was removed or has a disallowed role, the import is marked `refused` with a reason, all pending rows of that import are marked failed with that reason, no orders are written, and the message is acknowledged.
  - Each order insert runs inside a `SAVEPOINT import_row`. Row-level problems (bad date, quantity outside 1–1000, missing customer/product, wrong column count, conflicting deterministic order ID) are recorded as failed rows with a reason and acknowledged. **Temporary/database errors are rolled back to the savepoint and rethrown so the whole message transaction rolls back** and the message is retried.
  - **Idempotency**: each row has a ledger row keyed by `(org_id, import_id, row_number)`. The order ID is `IMP-<full import ID>-<rowNumber>`, so a retried message cannot create a second order. Rows already marked `done` or `failed` are skipped on duplicate delivery. A row is marked `done` only when its order was inserted in this transaction (`INSERT ... RETURNING order_id`) or the deterministic order and matching line item are already recorded for that row.
  - **Last delivery attempt**: with `max_retries: 3`, `msg.attempts` 4 is the last attempt. If that attempt still fails, unfinished rows for the message are marked failed with `FINAL_ATTEMPT_ROW_ERROR` in a separate committed transaction, the import is marked failed (unless already refused), and the message is still `retry()`ed so Cloudflare moves it to the dead-letter queue.
  - Messages are acknowledged with `msg.ack()` for expected outcomes and retried with `msg.retry()` for temporary failures; malformed queue messages are logged with sanitized info and acknowledged without processing.
- **`get_import_status` tool**: returns status, total/done/failed/pending row counts computed from the `order_import_rows` table (not from counters), `finished`, the refusal/failure reason, and up to 20 failed rows with reasons plus a truncation count. It only returns imports in the signed-in user's company **created by that signed-in user**. Read-only, so it does not count toward the write rate limit.
- **Queue configuration** (`wrangler.jsonc`): producer binding `ORDER_IMPORTS` -> `order-imports`; consumer on `order-imports` with `max_batch_size: 1`, `max_batch_timeout: 5`, `max_retries: 3`, `max_concurrency: 2`, and `dead_letter_queue: "order-imports-dlq"`. Both queues were created in Cloudflare. `order-imports-dlq` has no consumer, so exhausted messages stay there for inspection.
- **Additive migration** `db/migrations/010_order_imports.sql`: creates only the new tables `public.order_imports` and `public.order_import_rows` (plus an index, RLS policies and `step06_connector` grants). No existing tables were altered or dropped.

## Retry vs. no retry

- **Retry**: temporary database/connection errors (including anything thrown during a row's order insert, which rolls back the savepoint and then the whole message), D1 failures while re-checking membership, and failures writing the refusal/finalization updates. These are infrastructure problems a later attempt may fix.
- **No retry (ack)**: invalid row data, customer/product not belonging to the company, wrong column count, conflicting order ID, import refused because membership/role is gone, already-processed rows, and malformed messages. Retrying cannot fix these, so they are recorded as failed rows (or refused import) and acknowledged.
- **Exhausted retries**: after 4 deliveries the last attempt records remaining rows as failed and still retries; Cloudflare then routes the message to `order-imports-dlq`.

## Cloudflare Queues limits and future uploads

- **Message retention on the Cloudflare Workers Free plan is 24 hours.** Unconsumed messages (including messages sitting in `order-imports-dlq`) are retained for 24 hours on the Free plan, so inspect or drain the DLQ within that window; upgrade the plan if longer retention is needed.
- **File uploads ahead**: today the CSV travels as text inside the `bulk_import_orders` tool call, so it passes through the model's context and must stay within 500 rows / 100 KB. Once clients support MCP's File Uploads extension, the tool would return a pre-signed upload target (for example, Cloudflare R2 under an `org:<orgId>:` key) so the client uploads the CSV directly over HTTPS; `bulk_import_orders` would then receive the uploaded object's key/reference, validate its size and header, read batches from R2 and enqueue them. The bytes would no longer pass through the model, while the same size limits, tenant envelope, queue messages and idempotent consumer would remain in place.

## Deviations and limitations

- **Shared step-11 Neon branch and Hyperdrive configs (intentional).** There is no `step-12` Neon branch. Step 12's additive migration `010_order_imports` was applied to the **step-11 shared Neon branch** (`neondb`) and the **enterprise database** (`stockroom_enterprise`); existing tables and data were not altered or dropped. Earlier steps keep working because the migration only adds new tables.
- **Hyperdrive IDs in `wrangler.jsonc` are intentionally step-11's**: `HYPERDRIVE` uses step-11's config ID and `HYPERDRIVE_ENTERPRISE` uses step-11's enterprise config ID. The Cloudflare account is on the Free plan, which allows at most 10 Hyperdrive configs, and all 10 are already assigned to deployed step-06–step-11 Workers, so new step-12 Hyperdrive configs could not be created (Cloudflare error code 2019). This is a deliberate deviation forced by the Free plan limit; step-12 therefore shares step-11's Hyperdrive configs until the limit is raised or a slot is freed.
- The import tables are named `order_imports` and `order_import_rows` (the bootcamp text calls it an "imports" table); they are additive and tenant-scoped with RLS.
- Automated tests use an in-memory fake Postgres client (they cover CSV limits, batching, envelope content, idempotent replay, savepoint rollback, last-attempt finalization + retry, refusal on membership/role loss, status counts/summaries and scoping). A transaction-rollback RLS smoke test was also run against the shared and enterprise connectors. Live deploy/client testing in Claude and ChatGPT (and screenshots) are still to be done in the deploy/test task.
- Free plan queue retention of 24 hours means DLQ messages are not kept indefinitely.

## Automated checks

- `npm run typecheck`: passed (Wrangler types include `ORDER_IMPORTS: Queue`).
- `npm test`: 7 test files, 73 tests passed (21 new order-import tests).
- `npx wrangler deploy --dry-run`: bindings include `ORDER_IMPORTS` (order-imports queue), step-11 Hyperdrive configs, D1, KV, AI and UserState.
- RLS smoke test (rolled back): shared connector and enterprise connector both insert/read their own tenant's import rows and see 0 rows for another tenant.

## Reflection

What I learned: queues let a tool answer immediately while an idempotent consumer does the slow work, but every write must be safe to repeat because delivery is at-least-once.
What was hard: getting rollback boundaries right - a per-row savepoint for expected failures while temporary errors still abort the whole message, and recording failed rows on the final attempt before retrying to the dead-letter queue.
What I will learn next on my own: how ordered, multi-step jobs with waits and status differ from queue messages, starting with Cloudflare Workflows in step 13.
