# Step 14 Tasks - Progress

Date: 2026-12-27

## Pinned MCP SDK versions

- `@modelcontextprotocol/server`: `2.6.0` (exact)
- `@modelcontextprotocol/client`: `2.6.0` (exact)
- `@modelcontextprotocol/core`: `2.6.0` (exact)
- `@modelcontextprotocol/ext-apps`: `2.2.0` (exact)

## Completed

### SDK v2 upgrade (earlier stage)

- Migrated imports to `@modelcontextprotocol/server`, `@modelcontextprotocol/core`, and `@modelcontextprotocol/client`.
- Rewrote tool registration to v2 `registerTool`, Zod 4 schemas, and `createMcpHandler` for `/mcp`.
- Installed the skills extension and Tasks extension in stable order on each per-request `McpServer`.

### Stage 3: Workflow-backed Tasks

- `generate_sales_report` is now Task-based on the existing Workflow `generate-sales-report-14` (`GenerateSalesReportWorkflow`) through the v2 `TasksExtension`/`TaskStore`.
  - Only requests declaring `io.modelcontextprotocol/tasks` in per-request client capabilities get a Task; other clients get a tool error pointing at `start_sales_report`.
  - Task ID is the Workflow instance ID and the `public.reports.report_id`.
  - `tasks/get`, `tasks/update`, and `tasks/cancel` also enforce the strict Tasks declaration and scope every query by the caller's `org_id` and `started_by` (company + starter), not only the SDK's default OAuth principal.
- Added additive migration `db/migrations/012_sales_report_tasks.sql`:
  - New table `public.sales_report_tasks` with RLS `org_isolation` for `step06_connector`, plus `SELECT, INSERT, UPDATE` grants and `DELETE, TRUNCATE` revoked.
  - No changes to existing tables, indexes, policies, roles, or earlier steps' migrations.
- `WorkflowTaskStore` (`src/tasks.ts`):
  - Creates the task row and `public.reports` row together, then starts `REPORTS_WORKFLOW.create({ id: reportId, params })`.
  - If the Workflow binding is missing or `create` throws, marks both task and report `failed` with a clear error.
  - Uses a task TTL of 8 days (`SALES_REPORT_TASK_TTL_MS`) and a 1000 ms poll interval; TTL outlives the 1-hour confirmation wait and 7-day approval wait.
  - `update` validates form elicitation answers, stores them in `input_responses`, and sends the `report-confirmation` event to the Workflow only when all pending input keys are answered.
  - `cancel` marks the task `cancelled` and report `refused`/`cancelled` with a reason, then calls `Workflow.terminate()`.
  - `completed`, `failed`, and `cancelled` are final in SQL guards; late cancels and late Workflow steps do not overwrite them.
- Workflow `src/sales-report-workflow.ts`:
  - Reports progress through `statusMessage` during initialization, reading pages, saving, awaiting approval, and publishing.
  - Supports `year` + `months`: `year` is the ending calendar year and `months` is the number of calendar months ending December 31 of that year (for example `2024` + `18` = `2023-07-01` through `2024-12-31`). Year-only/12-month calls keep the previous params, summary shape, and monthly buckets.
  - Reports over 12 months:
    - Store `input_required` in `public.sales_report_tasks` (and `awaiting_confirmation` in the report) with a form elicitation request whose message and confirm field state the month range and distinct order count.
    - Wait with `step.waitForEvent("wait_for_confirmation", { type: "report-confirmation", timeout: "1 hour" })`.
    - Answer via `tasks/update`, which sends a `report-confirmation` event.
    - Verify company, report, starter, `answerUserId`, and `confirmed === true`, then re-check membership inside the Workflow after it resumes.
    - Re-check membership on timeout too. Removed users are cancelled with a clear reason; still-member timeouts expire the report and cancel the task.
    - Cancelling or timing out updates the reports row so it never remains running.
- Long-report confirmation is separate from report approval:
  - Chosen mechanism: MCP form elicitation embedded in the Task `input_required` request, answered only through `tasks/update` with the bare elicitation result.
  - Only the starter's company/user can reach and answer the task; no tool lets the model confirm a long report itself.
  - `approve_report` remains the separate admin approval after the report is saved.
  - Clients supporting neither Tasks nor form elicitation: `generate_sales_report` refuses non-Tasks clients (tool error) and returns `-32021` with `requiredCapabilities: { elicitation: { form: {} } }` for Tasks clients without form elicitation; the fallback `start_sales_report` refuses reports over 12 months with a clear error. Long-report confirmation cannot be skipped.
- Kept `start_sales_report` and `get_report_status` as fallbacks. `start_sales_report` accepts up to 12 months and rejects over 12 months before creating any row or Workflow.
- Removed the old proof-only UserState task methods (`createTask`, `getTask`, `StoredTask`) now that tasks are Workflow/Postgres-backed.

### Stage 4: TaskStatus widget and pre-deploy checks

- Added the `TaskStatus` MCP Apps widget (`widgets/TaskStatus.tsx`, `widgets/task-status-model.ts`, `widgets/task-status-entry.html`, `widgets/task-status-entry.tsx`) and built it into `dist/widgets/task-status-entry.html`.
  - Linked `generate_sales_report` to `ui://task-status.html` with `_meta.ui.resourceUri` via `registerAppTool`; registered the resource with `registerAppResource` in `src/index.ts`.
  - If the host sends the Task handle to the widget while it is running, the widget polls the existing fallback `get_report_status` tool with `runId = taskId` and shows only the real status/current step; it does not invent progress or a fake confirmation button.
  - In `input_required` it tells the user to confirm via the client form and states that the widget cannot submit the answer.
  - When the task finishes, it shows the real report summary from the completed result or report status.
- Host rendering while a task is still running is not guaranteed by the MCP Apps/Tasks specs or `@modelcontextprotocol/ext-apps` 2.2.0: there is no task-specific widget API, and the host decides whether to render a linked widget for a `resultType: "task"` tool result. Claude Code's MCP Apps support is not present in the terminal client, and Claude Desktop has a known issue where a task's `input_required` form is not surfaced while the chat is idle. The widget must not fake running-state display; live client verification is still needed after deploy.
- Pre-deploy check results:
  - `wrangler.jsonc` compared field-by-field with step 13: only the 5 step-specific fields differ (`name`, queue producer, queue consumer, `BASE_URL`, Workflow name). Shared resources are identical: D1 `learn-mcp-step-07` (`c4f861e2-5769-4d19-a20a-51ffcb49729c`), AI, KV `SETTINGS` (`64ca2a712a2e407c975b914a152e90e6`), Hyperdrive `646361b9060b4d0f96118780d08bb3ad`, Hyperdrive `5c2cc0c8e0554b4dbfd8ef1bc6e6d9a3`, `USER_STATE` DO migration `v1`, `compatibility_date`/`nodejs_compat`, observability, and `RATE_LIMIT_PER_MINUTE`.
  - `order-imports-14` and `order-imports-14-dlq` do not exist yet; existing queues are `order-imports`, `order-imports-dlq`, `order-imports-13`, `order-imports-13-dlq`.
  - `learn-mcp-step-14` has not been deployed/created yet, so `BETTER_AUTH_SECRET` is not set on it; the local `.dev.vars` has the key. It must be set after deploy creates the Worker.
  - Read-only database checks: both the shared step-11 branch (`ep-fragrant-art-berz5xwl`, `neondb`) and step-11-enterprise (`ep-aged-rain-beyjt14m`, `stockroom_enterprise`, the origin behind `HYPERDRIVE_ENTERPRISE`) are at migration `011_reports`, have no `public.sales_report_tasks` table, and have the `step06_connector` role.
  - No SQL, queues, secrets or deployment have been changed remotely yet.

### Stage 4: approved remote rollout

- Confirmed Hyperdrive `5c2cc0c8e0554b4dbfd8ef1bc6e6d9a3` (`learn-mcp-step-11-enterprise`) really uses host `ep-aged-rain-beyjt14m.c-9.us-east-2.aws.neon.tech`, database `stockroom_enterprise`, matching the pre-deploy report. The shared branch owner connection is `ep-fragrant-art-berz5xwl.c-9.us-east-2.aws.neon.tech`/`neondb`; the enterprise owner connection came from `step-08-semantic-search-pgvector/.dev.vars` `STEP_7_DATABASE_URL_ENTERPRISE`.
- Applied `012_sales_report_tasks.sql` additively to both databases:
  - Shared step-11 branch: applied through `scripts/run-migrations.js`; migration recorded as `012_sales_report_tasks`.
  - Enterprise database (`stockroom_enterprise` behind `HYPERDRIVE_ENTERPRISE`): applied transactionally with owner credentials; migration recorded as `012_sales_report_tasks`.
  - Verified in both: `public.sales_report_tasks` exists with 15 columns, `org_isolation` policy for `step06_connector`, and `INSERT, SELECT, UPDATE` grants (`DELETE`/`TRUNCATE` not granted).
- Created only the two approved queues: `order-imports-14` and `order-imports-14-dlq`. Queue list confirms the existing queues are untouched.
- Deployed `learn-mcp-step-14` with `npm run deploy` (widgets built first).
  - URL: `https://learn-mcp-step-14.colearnmcp2026.workers.dev`
  - Version ID: `1837dc4c-810b-4ecf-8fef-6d4a03eb9af9`
  - Bindings: D1 `learn-mcp-step-07`, KV `SETTINGS`, Hyperdrive `646361b9060b4d0f96118780d08bb3ad`, Hyperdrive `5c2cc0c8e0554b4dbfd8ef1bc6e6d9a3`, AI, Queue `order-imports-14`, Workflow `generate-sales-report-14` (`GenerateSalesReportWorkflow`), Durable Object `USER_STATE`.
- Set `BETTER_AUTH_SECRET` on `learn-mcp-step-14` from local `.dev.vars` without printing the value; `wrangler secret list --name learn-mcp-step-14` shows `BETTER_AUTH_SECRET` (`secret_text`).
- Post-deploy verification:
  - `POST https://learn-mcp-step-14.colearnmcp2026.workers.dev/mcp` returns `401` with JSON-RPC `"missing authorization header"` and `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`.
  - `GET /.well-known/oauth-protected-resource/mcp` returns `200` on step 14.
  - Older Workers `step-07` through `step-13` all return `401` on unauthenticated `/mcp` with the same auth challenge and `200` on their OAuth protected-resource metadata; none return `5xx` or `404`.
  - Read-only Company A order dates (no data added): shared database has 36 orders from `2026-06-27` through `2026-12-25` across 7 months (`2026-06` to `2026-12`); the enterprise database has 0 orders for Company A.
- Live client test (2026-12-27, claude.ai connector): the client did not declare the Tasks extension. Both 12-month and 18-month `generate_sales_report` calls returned the expected refusal, no Task was created, and the client exposed no `tasks/cancel` control. The model did not bypass confirmation through `start_sales_report`. This confirms the non-Tasks refusal path; long-report confirmation, `tasks/cancel`, and running TaskStatus widget rendering still need a Tasks-capable client.
- Live host rendering of the TaskStatus widget while a task is running still needs client verification; no host behavior has been faked. The MCP `/mcp` URL and client test plan were provided after deploy.

## Tests

- No wake-up hook was added to membership removal. Membership is checked when an answer arrives in the store, inside the Workflow after it resumes, and on timeout.
- `tests/tasks.test.ts` covers:
  - `year` + `months` start/end dates, validation, year-only shape preservation, and 18-month monthly buckets.
  - Fallback `start_sales_report` refusal over 12 months and unchanged <=12-month start.
  - Tasks-only Task creation, Task ID = Workflow ID, TTL/poll settings, and non-Tasks/legacy refusal.
  - `-32021` form elicitation capability requirement over 12 months.
  - Form `input_required` contents: months, dates, distinct order count, required boolean schema.
  - `tasks/update` accept/decline/invalid shapes, event payload, Workflow resume, and completed Task result.
  - Other company and other user refused `tasks/get`, `tasks/update`, `tasks/cancel` as `Task not found` with no side effects.
  - Cancel terminates the Workflow, updates task and reports row, is idempotent, and resists late Workflow steps.
  - Completed/failed/cancelled terminal immutability against late cancel, update, and Workflow steps.
  - Workflow start failure marks task and report failed.
  - Removed user: store rejects/cancels on answer arrival, Workflow cancels after resume, timeout cancels with clear reason, still-member timeout expires report.
  - Removed user's `tasks/update` rejected by the real `/mcp` request path before the store still ends with the task cancelled via the Workflow timeout membership check.
- `tests/migrations.test.ts` verifies `012_sales_report_tasks.sql` is the next migration after `011`, keeps step 11-13 migrations' SQL intact, and only adds the new table/index/policy/grants without destructive or shared-resource changes.
- `tests/task-status-model.test.ts` covers Task handle parsing, `input_required` wording, completed/nested Task results, report status phase mapping (running, reading pages, awaiting approval, published, cancelled, refused, expired, failed), not-found starting state, and terminal phases.
- `tests/widgets.test.ts` verifies four widget tool links/resources (including `ui://task-status.html`) and four self-contained built HTML files.
- Full suite: `npm test` -> 11 files, 117 tests passed.
- Typecheck: `npm run typecheck` (`wrangler types && tsc`) -> passed.

## Not done by instruction

- No commit or push. The approved Stage 4 remote actions (additive migration to both databases, two step-14 queues, deploy of `learn-mcp-step-14`, and setting `BETTER_AUTH_SECRET`) are complete.
- Live TaskStatus widget rendering while a task is running remains unverified until testing in real clients; no fake progress or fake confirmation UI was added.
