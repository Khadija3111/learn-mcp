https://learn-mcp-step-10.colearnmcp2026.workers.dev/mcp

# Step 10: Skills over MCP — Notes

## What the Inspector output shows
- MCP Inspector CLI `skills/list` listed both skills: `monthly-sales-review` (version `1.2.0`, size `3129`) and `company-playbook` (version `2`, size `560`).
- `skills/get` for `skill://company-playbook/SKILL.md` returned `metadata.version: "2"` and digest `sha256:9cebabe848e822351cb3574cd42b008a763808a1e3889b4743566585ad137e5a`. That differs from the version-1 digest `sha256:193976914c5b8c36a5dc48f29af546c48f68b2addc3fa0521b12f8b83310f747`.
- `resources/read` for `skill://company-playbook/SKILL.md` returned the skill text with version `2` and `Monthly sales target: 60,000` (also `Payment terms: Net 30` and `Refunds over 500 need manager sign-off.`).
- `skills/list --verify` verified both skills (`outcome: "verified"`, no conformance errors; 2 skills, 2 files).
- An admin call to `update_company_playbook` returned `Company playbook updated (version 2).` with structured `version: 2`; the earlier Inspector read showed version `1` and the old digest above.
- Protocol: `2025-11-25` (SDK v1.32.3; no `2026-07-28` negotiation; `server/discover` is handled by a custom handler, but the server protocol is 2025-11-25).
- No AI model was seen loading a skill. Client re-approval was not tested: the Inspector CLI read the updated version directly and no approval prompt was observed.

## Enterprise deviation
- With an enterprise-tier account, Inspector `skills/list` returned only `monthly-sales-review`; `skills/get` and `resources/read` for `skill://company-playbook/SKILL.md` returned `-32602`; `get_company_playbook` and `update_company_playbook` returned `isError: true` with `Company playbook is not available for enterprise tenants.`
- With a shared-tier account, both skills were listed, read and verified.

## Fallback tools (clients without Skills over MCP)
- `get_sales_review_guide` — returns the shared `monthly-sales-review` `SKILL.md` text.
- `get_company_playbook` — returns the current company's playbook settings as quoted data (enterprise tenants get the refusal above).

## CIMD sign-in note
- The server advertises `client_id_metadata_document_supported: true` and has no dynamic client registration (`registration_endpoint` absent). The Inspector CLI therefore needs the documented public CIMD client:
  `--client-metadata-url https://www.mcpjam.com/.well-known/oauth/client-metadata.json`
  and `--callback-url http://127.0.0.1:6274/oauth/callback`, then browser sign-in as the account whose company tier you want to test (shared vs enterprise).
- On this Windows machine the Inspector could not write OAuth tokens to the OS keychain (2560-character limit), so each CLI invocation re-authorized; no tokens or cookies were saved in the repo.

## Admin / member rule
- The admin-only rule for `update_company_playbook` (a `member` gets `Forbidden: Only company admins can update the company playbook.` and no save; an admin can update; no tool accepts a company ID) is covered by the automated test `tests/company-playbook.test.ts` test `(b)` only. It was not exercised against the live server with a member account in the Inspector.

## Test prompts
Prompts to try in Claude and ChatGPT (not yet run there; no AI model was seen loading a skill):
- `monthly-sales-review`: "Prepare our monthly sales review for November 2026." (or "Give me a month-end sales recap for last month.")
- `company-playbook`: "Using our company playbook, what are our sales targets, payment terms and sign-off steps?"
- Run as users from two different companies: a shared-tier company (expects both skills) and an enterprise-tier company (expects only `monthly-sales-review`; playbook tools refuse).

## Client support
- Per `ext-skills/docs/implementations.md` (https://github.com/modelcontextprotocol/ext-skills/blob/main/docs/implementations.md): Claude is `beta` (public beta for connectors; on by default for Pro, Max and Ultra plans), Claude Code is `beta` (since v2.1.331), ChatGPT and Codex are `planned` (skill import rolled back in November 2026), and MCP Inspector is `official`/`partial` with CLI skill verification (since 2.6.0).
- Official client support matrix: https://modelcontextprotocol.io/extensions/client-matrix

## Automated checks and deploy
- `npm test`: 3 test files passed, 32 tests passed.
- `npm run build`: widget build complete; `npx tsc --noEmit` exit 0.
- `npm run deploy`: deployed `learn-mcp-step-10` to https://learn-mcp-step-10.colearnmcp2026.workers.dev (Current Version ID: d8cbc285-ec34-4f68-94fe-71014cc00b6b).

## Project defence video
[TODO: add link]

## Reflection
