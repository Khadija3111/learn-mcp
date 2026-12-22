https://learn-mcp-step-11.colearnmcp2026.workers.dev/mcp

# Step 11: Per-User State with Durable Objects — Notes

## What was built
- `UserState` Durable Object (`src/user-state.ts`), bound as `USER_STATE` with SQLite storage via the `v1` `new_sqlite_classes` migration. Objects are named from the verified tenant context as `org:<orgId>:user:<userId>`, never from tool input.
- Draft order tools `add_to_draft`, `view_draft`, `clear_draft` and `submit_draft` store the draft in the user's object. `submit_draft` reuses the existing create-order logic, locks the draft while saving and clears it only after the order is saved.
- Per-user write-tool rate limit: at most 20 write-tool calls per minute (`RATE_LIMIT_PER_MINUTE` var) in an exact sliding 60-second window kept in object storage. Every non-read-only tool checks it first and returns `isError` with `retryAfterSeconds` and `limit`.
- 24-hour draft clean-up alarm: moved to `now + 24h` on each draft change, removed on clear or successful submit, and re-checks `updatedAt` when it fires. It deletes only the draft key and leaves rate-limit data intact.
- Logs are prefixed `[UserState]` and include only the short object id and counts, with no draft contents, user or customer data.

## Automated checks and deploy
- `npm test`: 6 test files, 52 tests passed.
- `npx wrangler deploy` from `step-11-durable-objects/`: deployed `learn-mcp-step-11` to https://learn-mcp-step-11.colearnmcp2026.workers.dev (Current Version ID `9b07fead-dac9-4a78-a836-16a60e251818`). Bindings include `USER_STATE` (UserState), `SETTINGS`, `DB`, `HYPERDRIVE`, `HYPERDRIVE_ENTERPRISE`, `AI`, `BASE_URL` and `RATE_LIMIT_PER_MINUTE`.
- Without a token, `GET /mcp` and `POST /mcp` return `401 Unauthorized` with `WWW-Authenticate: Bearer resource_metadata="https://learn-mcp-step-11.colearnmcp2026.workers.dev/.well-known/oauth-protected-resource/mcp"`.
- OAuth protected-resource metadata (`/.well-known/oauth-protected-resource` and `/mcp`) and authorization-server metadata (`/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration`) all use the `learn-mcp-step-11.colearnmcp2026.workers.dev` host.

## Deviations and limitations
- Local tests run in Node (Vitest 5) with a `cloudflare:workers` stub and an in-memory fake `UserState` storage/namespace; `@cloudflare/vitest-pool-workers` is not installed because it is incompatible with Vitest 5. The real Durable Object binding and migration are verified by the deployment.
- Read-only widget tools `list_orders`, `get_sales_summary` and `show_order_form` were given `readOnlyHint: true` so they do not count toward the write-tool limit.
- Rate limiting is per user and shares one bucket across all write tools, including admin-only ones. Admin role checks run after the rate-limit check, so a forbidden write attempt still counts.
- `RATE_LIMIT_PER_MINUTE` accepts a string or number; invalid or non-positive values fall back to 20.
- A failed or unknown submit outcome keeps the draft and its existing clean-up alarm; an unknown outcome holds the 2-minute submit lock until it expires.
- `wrangler deploy` warned that `workers_dev` and preview URLs are enabled by default and that the Text module rule has no fallthrough; these were left as copied from earlier steps.
- Client testing in Claude and ChatGPT (and the `claude.png` / `chatgpt.png` screenshots) has not been done yet.

## Reflection
