# NOTES.md - Step 9: Generative UI with MCP Apps

Live `/mcp` URL: https://learn-mcp-step-09.colearnmcp2026.workers.dev/mcp

## What this step does
- Three React widgets built with `@modelcontextprotocol/ext-apps`, each served as a `ui://` resource with mime type `text/html;profile=mcp-app`:
  - `list_orders` -> OrdersTable (`ui://orders-table.html`)
  - `get_sales_summary` -> SalesChart (`ui://sales-chart.html`)
  - `show_order_form` -> OrderForm (`ui://order-form.html`), which calls `create_order` back through the host with `app.callServerTool`
- `create_order` stays a plain tool with no widget link.
- Widgets are bundled to self-contained HTML in `dist/widgets/` and imported as text into the Worker (`npm run deploy` builds them first).

## Verified
- `tools/list` shows the three widget tools with `_meta.ui.resourceUri`; `resources/list` shows the three `ui://` resources; `resources/read` returns the built HTML (non-empty, `text/html;profile=mcp-app`).
- Renders in claude.ai and ChatGPT (screenshots: `claude.png`, `chatgpt.png`).
- Tenant isolation: the company comes from the session, never from tool input; every tool the widgets call re-checks the caller's company (RLS on Neon).
- `npm test` passes (widget wiring, URI matching, self-contained HTML); `npm run typecheck` is clean; `/mcp` returns 401 without a token.

## Problems fixed along the way
- The Vite build split React into a shared chunk (`./jsx-runtime.js`), so the HTML had nothing to run inside the host sandbox and claude.ai fell back to the raw JSON card. Fixed by building each widget in its own single-file Vite run and failing the build if any external reference remains.
- OrdersTable showed empty Product/Qty/Unit Price columns because `list_orders` returns one row per order (`order_id`, `order_date`, `customer_name`, `customer_email`, `total`); the columns now match the tool output.
- Seeded demo data for the signed-in company on the step 9 Neon branch so the widgets return rows.

## Reflection
What I learned: an MCP App is only half the server — the widget HTML is a single resource string, so it has to be fully self-contained and wired to the host through the ext-apps `App` class.
What was hard and how I got past it: the widget registered fine but still didn't render; checking the built HTML showed an external chunk import that could never load in the sandbox, so I rebuilt each widget as one self-contained file.
What I will learn next on my own: how Skills over MCP let one server ship reusable procedures and per-company guidance on top of these tools and widgets.
