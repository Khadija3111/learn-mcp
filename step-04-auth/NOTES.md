
`https://learn-mcp-step-04.khadija3111.workers.dev/mcp`

## Deployment Notes
Deployed to Cloudflare Workers using `wrangler deploy`. The Worker is named `learn-mcp-step-04` and serves the MCP endpoint at `/mcp`. D1 database configured for Better Auth, Workers KV for notes storage. Better Auth secret set via `wrangler secret put BETTER_AUTH_SECRET`.

## Testing Notes
Tested locally with `wrangler dev` and MCP Inspector at `http://localhost:8787/mcp`. Verified:
- OAuth authorization server metadata at `/.well-known/oauth-authorization-server`
- OAuth protected resource metadata at `/.well-known/oauth-protected-resource`
- Sign-in page at `/sign-in` with email+password
- Consent page at `/consent` preserving raw query string for HMAC validation
- MCP tools (list_notes, get_note, create_note, delete_note, list_company_members) work with Bearer token auth

## Reflection
What I learned:
- How to build a remote MCP server on Cloudflare Workers using `createMcpHandler` (not the deprecated `McpAgent`)
- Better Auth integration with D1 for auth database and Neon for business data (though step 4 uses KV for notes)
- The organization plugin provides multi-tenancy (companies) with roles
- CIMD (Client ID Metadata Document) enables automatic client registration
- OAuth signed query (oauth_query + sig + exp) preserves authorization parameters across redirects and is validated via HMAC-SHA256
- The consent flow validates the signed oauth_query HMAC before showing consent and again on submit
- Row-level security pattern: every business row carries `org_id`, enforced per-transaction
- Workers KV is suitable for small, read-mostly per-user data (notes)

What was hard and how I got past it:
- Getting cookie forwarding right across sign-in/up → consent redirects: used `forwardSetCookies` helper to copy Set-Cookie headers
- Preserving the exact raw OAuth query string on the consent page: captured `new URL(request.url).search.slice(1)` instead of `URLSearchParams.toString()` to avoid re-encoding `+` vs `%20` which breaks HMAC
- Understanding the difference between `oauth2/authorize` (OAuth provider endpoint) and `/consent` (custom consent page that forwards to `/oauth2/consent`)
- CIMD plugin requires a fetch function for client metadata; wrote a Workers-compatible fetch wrapper

What I will learn next on my own:
- Step 5: Relational databases with Neon, Hyperdrive, and row-level security
- Step 6: Production data tools (pagination, transactions)
- Step 7: Multi-tenancy isolation models and cross-tenant tests