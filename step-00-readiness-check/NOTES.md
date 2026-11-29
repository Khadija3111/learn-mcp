# Step 00 Readiness Check - Notes

## Tool Versions (from last check)

- **node**: v24+ (updated)
- **npm**: 10.9.9
- **git**: 2.34.1
- **wrangler**: (downloaded/installed)

---

## Readiness Check Results

| Check | Passed? | What I read |
|-------|---------|-------------|
| 1. Git and GitHub | ✅ | Checked diff of `NOTES.md` (26-line file added with tool versions and empty results table), committed with summary "step-00: readiness check", created tag `step-00-done`, and verified on fork's GitHub page |
| 2. The terminal | ✅ | All commands (`node --version`, `npm --version`, `git --version`, `npx wrangler --version`) print version numbers, environment variable set and read back, understood that shell env vars don't persist in new terminal windows |
| 3. Reading TypeScript | ✅ | Understood `checkStock` is async (returns Promise), `await` waits for fetch to finish, 404 returns `res.ok === false` not a rejection |
| 4. HTTP, JSON and APIs | ✅ | `curl` returned status 200, `content-type: application/json;`, `"default_branch": "main"`, and would expect 404 if repo doesn't exist |
| 5. SQL basics | ⚠️ | Described query behavior but didn't provide the final result row with customer name and total sales |
| 6. Keeping secrets safe | ✅ | Identified `.dev.vars` in `.gitignore`, correctly noted local reads from `.dev.vars` and production reads from `wrangler secret put`, said to rotate the exposed key first |
| 7. Working with Claude in a Claude project | ✅ | Created project with local folder and GitHub fork, configured "never commit" instructions, Claude proposed a plan before acting, selected remote HTTP deployment model (`StreamableHTTPServerTransport`), asked about permissions/folders/accounts, confirmed no commits created by Claude |

---

*Complete this table after taking each test. For checks you didn't pass, list the book sections you read before retaking the test.*