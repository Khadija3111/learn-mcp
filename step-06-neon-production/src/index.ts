import { betterAuth } from "better-auth";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { jwt, emailOTP } from "better-auth/plugins";
import { organization as organizationPlugin } from "better-auth/plugins";
import { mcp, requireMcpAuth } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { schema, member, user, organization as orgTable } from "./auth-schema";
import * as queries from "./queries";
import { forTenant } from "./db";

/**
 * CORS headers for public metadata endpoints
 */
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

/**
 * Add CORS headers to response
 */
function withCORS(response: Response): Response {
  const newHeaders = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders)) newHeaders.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers: newHeaders });
}

interface Env {
  DB: any;
  HYPERDRIVE: { connectionString: string };
}

interface AuthContext {
  userId: string;
  orgId: string;
  role: string;
}

/**
 * Factory function that creates a fresh McpServer instance for each request with auth context.
 * Tools use the signed-in user's orgId from the session (never from tool input).
 */
function createServer(env: Env, auth: AuthContext) {
  const { orgId, role } = auth;

  const server = new McpServer({ name: "learn-mcp-step-06", version: "0.0.1" });

  // Admin-only: list company members (D1-only)
  server.tool("list_company_members", "List all members in the current user's company. Admin only.", {}, { readOnlyHint: true, openWorldHint: false, title: "List Company Members" }, async () => {
    if (role !== "admin") {
      return { content: [{ type: "text", text: "Forbidden: Only company admins can list members." }], isError: true };
    }
    const db = drizzle(env.DB as any);
    const members = await db
      .select({
        userId: member.userId,
        name: user.name,
        email: user.email,
        role: member.role,
        createdAt: member.createdAt,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(eq(member.organizationId, orgId));
    return { content: [{ type: "text", text: `Company members (${members.length}):\n` + members.map((m) => `- ${m.name} (${m.email}) — ${m.role}`).join("\n") }], structuredContent: { members } };
  });

  // --- describe_schema: lists tables, columns, types and keys from information_schema ---
  // for public and staging schemas. Runs through forTenant so RLS applies.
  server.tool("describe_schema", "List all tables, columns, types and keys (primary/foreign) from information_schema for public and staging schemas. No org_id needed; schema is shared.", {}, { readOnlyHint: true, openWorldHint: false }, async () => {
    return forTenant(env, orgId, async (client) => {
      const info = await queries.getSchemaInfo(client);
      return { content: [{ type: "text", text: JSON.stringify(info, null, 2) }], structuredContent: info };
    });
  });

  // --- answer_business_question: 10 fixed parameterized questions scoped to org_id ---
  // Each query uses LIMIT, casts numbers with ::text, and includes org_id in ON clause.
  // Optional: limit (integer 1-50, default 50), year (integer 2000-2100, defaults to 2024).
  server.tool("answer_business_question", "Ask a fixed business question about the data, scoped to the session's org_id. Input: enum of 10 question names, plus optional limit (1-50) and year (2000-2100). Returns numbers as proper numeric types.", {
    question: z.enum([
      "monthly_revenue",
      "top_products",
      "best_customers",
      "revenue_by_category",
      "revenue_by_city",
      "average_order_value",
      "orders_per_month",
      "new_customers_per_month",
      "repeat_customers",
      "price_paid_vs_list_price"
    ]),
    limit: z.number().int().min(1).max(50).optional(),
    year: z.number().int().min(2000).max(2100).optional()
  }, { readOnlyHint: true, openWorldHint: false }, async ({ question, limit, year }: { question: string; limit?: number; year?: number }) => {
    const validatedLimit = limit ?? 50;
    const validatedYear = year ?? 2024;

    return forTenant(env, orgId, async (client) => {
      const results: Record<string, any> = {};

      switch (question) {
        case "monthly_revenue":
          results.monthly_revenue = await queries.getMonthlyRevenue(client, orgId, validatedYear, validatedLimit);
          break;
        case "top_products":
          results.top_products = await queries.getTopProducts(client, orgId, validatedLimit);
          break;
        case "best_customers":
          results.best_customers = await queries.getBestCustomers(client, orgId, validatedLimit);
          break;
        case "revenue_by_category":
          results.revenue_by_category = await queries.getRevenueByCategory(client, orgId, validatedLimit);
          break;
        case "revenue_by_city":
          results.revenue_by_city = await queries.getRevenueByCity(client, orgId, validatedLimit);
          break;
        case "average_order_value":
          results.average_order_value = await queries.getAverageOrderValue(client, orgId);
          break;
        case "orders_per_month":
          results.orders_per_month = await queries.getOrdersPerMonth(client, orgId, validatedLimit);
          break;
        case "new_customers_per_month":
          results.new_customers_per_month = await queries.getNewCustomersPerMonth(client, orgId, validatedLimit);
          break;
        case "repeat_customers":
          results.repeat_customers = await queries.getRepeatCustomers(client, orgId);
          break;
        case "price_paid_vs_list_price":
          results.price_paid_vs_list_price = await queries.getPricePaidVsListPrice(client, orgId, validatedLimit);
          break;
        default:
          results.error = "Invalid question parameter";
      }

      return { content: [{ type: "text", text: JSON.stringify(results, null, 2) }], structuredContent: results };
    });
  });

  // Tool: compare_designs — compare the same question against flat and normalized designs
  server.tool("compare_designs", "Compare a business question against flat (staging.flat_sales) and normalized (public) designs, scoped to the session's org_id. Enums: customer_cities, total_revenue, product_name_variants. Returns differences between designs. Note: orgId is NOT accepted from tool input — it comes from the signed-in session.", {
    question: z.enum(["customer_cities", "total_revenue", "product_name_variants"])
  }, { readOnlyHint: true, openWorldHint: false }, async ({ question }: { question: string }) => {
    return forTenant(env, orgId, async (client) => {
      const results: Record<string, any> = {};

      switch (question) {
        case "customer_cities":
          results.customer_cities = await queries.compareCustomerCities(client, orgId);
          break;
        case "total_revenue":
          results.total_revenue = await queries.compareTotalRevenue(client, orgId);
          break;
        case "product_name_variants":
          results.product_name_variants = await queries.compareProductNameVariants(client, orgId);
          break;
        default:
          results.error = "Invalid question parameter";
      }

      return { content: [{ type: "text", text: JSON.stringify(results, null, 2) }], structuredContent: results };
    });
  });

  // --- list_orders: paginated orders with filters ---
  server.tool("list_orders", "List orders with optional filters (date range, customer, product) and cursor pagination. Keyset pagination on (order_date, order_id). Returns order totals computed from order_items.", {
    dateFrom: z.string().optional().describe("Start date YYYY-MM-DD"),
    dateTo: z.string().optional().describe("End date YYYY-MM-DD"),
    customerId: z.string().optional().describe("Filter by customer_id"),
    productId: z.string().optional().describe("Filter by product_id"),
    cursor: z.string().optional().describe("Opaque cursor from previous page"),
    limit: z.number().int().min(1).max(50).optional().default(20).describe("Page size (1-50, default 20)")
  }, { readOnlyHint: true, openWorldHint: false }, async ({ dateFrom, dateTo, customerId, productId, cursor, limit }) => {
    return forTenant(env, orgId, async (client) => {
      let where = "WHERE o.org_id = $1";
      const params: any[] = [orgId];
      let paramIndex = 2;

      if (dateFrom) {
        where += ` AND o.order_date >= $${paramIndex++}`;
        params.push(dateFrom);
      }
      if (dateTo) {
        where += ` AND o.order_date <= $${paramIndex++}`;
        params.push(dateTo);
      }
      if (customerId) {
        where += ` AND o.customer_id = $${paramIndex++}`;
        params.push(customerId);
      }
      if (productId) {
        where += ` AND EXISTS (
          SELECT 1 FROM public.order_items oi
          WHERE oi.org_id = o.org_id AND oi.order_id = o.order_id AND oi.product_id = $${paramIndex}
        )`;
        params.push(productId);
      }

      // Cursor decode (order_date, order_id)
      if (cursor) {
        try {
          const decoded = JSON.parse(Buffer.from(cursor, 'base64').toString());
          if (!decoded.order_date || !decoded.order_id) throw new Error('Invalid cursor');
          // order_date in cursor is YYYY-MM-DD; cast to date for comparison
          where += ` AND (o.order_date < $${paramIndex}::date OR (o.order_date = $${paramIndex}::date AND o.order_id < $${paramIndex + 1}))`;
          params.push(decoded.order_date, decoded.order_id);
          paramIndex += 2;
        } catch {
          return { content: [{ type: "text", text: "Invalid cursor: must be base64-encoded JSON with order_date and order_id" }], isError: true };
        }
      }

      // Fetch LIMIT + 1 to detect hasMore
      const fetchLimit = limit + 1;
      params.push(fetchLimit);

      const query = `
        SELECT
          o.order_id,
          o.order_date,
          o.customer_id,
          c.name AS customer_name,
          c.email AS customer_email,
          SUM(oi.unit_price * oi.quantity) AS total
        FROM public.orders o
        JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
        LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        ${where}
        GROUP BY o.order_id, o.order_date, o.customer_id, c.name, c.email
        ORDER BY o.order_date DESC, o.order_id DESC
        LIMIT $${paramIndex}
      `;

      const result = await client.query(query, params);
      const rows = result.rows;
      const hasMore = rows.length > limit;
      if (hasMore) rows.pop();

      let nextCursor: string | undefined;
      if (hasMore && rows.length > 0) {
        const last = rows[rows.length - 1];
        // order_date is DATE type; store as YYYY-MM-DD for cursor comparison
        const orderDate = last.order_date instanceof Date ? last.order_date.toISOString().split('T')[0] : String(last.order_date).split('T')[0];
        nextCursor = Buffer.from(JSON.stringify({ order_date: orderDate, order_id: last.order_id })).toString('base64');
      }

      return {
        content: [{ type: "text", text: JSON.stringify({ data: rows, hasMore, nextCursor }, null, 2) }],
        structuredContent: { data: rows, hasMore, nextCursor }
      };
    });
  });

  // --- get_sales_summary: totals by month, product, or customer ---
  server.tool("get_sales_summary", "Get sales totals grouped by month, product, or customer. Optional date range and top-N limit.", {
    groupBy: z.enum(["month", "product", "customer"]).describe("Group by month, product, or customer"),
    dateFrom: z.string().optional().describe("Start date YYYY-MM-DD"),
    dateTo: z.string().optional().describe("End date YYYY-MM-DD"),
    limit: z.number().int().min(1).max(100).optional().default(20).describe("Top N results (1-100, default 20)")
  }, { readOnlyHint: true, openWorldHint: false }, async ({ groupBy, dateFrom, dateTo, limit }) => {
    return forTenant(env, orgId, async (client) => {
      let query: string;
      const params: any[] = [orgId];
      let paramIndex = 2;

      let where = "WHERE o.org_id = $1";
      if (dateFrom) { where += ` AND o.order_date >= $${paramIndex++}`; params.push(dateFrom); }
      if (dateTo) { where += ` AND o.order_date <= $${paramIndex++}`; params.push(dateTo); }

      if (groupBy === "month") {
        query = `
          SELECT TO_CHAR(o.order_date, 'YYYY-MM') AS month,
            ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2)::text AS total
          FROM public.orders o
          JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          ${where}
          GROUP BY TO_CHAR(o.order_date, 'YYYY-MM')
          ORDER BY month DESC
          LIMIT $${paramIndex}
        `;
      } else if (groupBy === "product") {
        query = `
          SELECT p.name AS product, ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2)::text AS total
          FROM public.order_items oi
          JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
          ${where}
          GROUP BY p.name
          ORDER BY total DESC
          LIMIT $${paramIndex}
        `;
      } else { // customer
        query = `
          SELECT c.name AS customer, c.email, ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2)::text AS total
          FROM public.order_items oi
          JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
          JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
          ${where}
          GROUP BY c.name, c.email
          ORDER BY total DESC
          LIMIT $${paramIndex}
        `;
      }

      params.push(limit);
      const result = await client.query(query, params);
      return {
        content: [{ type: "text", text: JSON.stringify({ groupBy, data: result.rows }, null, 2) }],
        structuredContent: { groupBy, data: result.rows }
      };
    });
  });

  // --- create_order: create order with items in one transaction ---
  server.tool("create_order", "Create a new order with one or more line items. Copies current product price into unit_price. Validates customer and products belong to the company.", {
    customerId: z.string().describe("Customer ID"),
    items: z.array(z.object({
      productId: z.string(),
      quantity: z.number().int().min(1).max(1000)
    })).min(1).max(20).describe("1-20 line items")
  }, { readOnlyHint: false, destructiveHint: false, idempotentHint: false }, async ({ customerId, items }) => {
    // Check for duplicate productIds in the request
    const productIds = items.map(i => i.productId);
    const uniqueProductIds = new Set(productIds);
    if (productIds.length !== uniqueProductIds.size) {
      return { content: [{ type: "text", text: "Duplicate product_id in items" }], isError: true };
    }

    return forTenant(env, orgId, async (client) => {
      // 1. Verify customer belongs to this org
      const cust = await client.query(
        "SELECT customer_id FROM public.customers WHERE org_id = $1 AND customer_id = $2",
        [orgId, customerId]
      );
      if (cust.rows.length === 0) {
        return { content: [{ type: "text", text: "Customer not found" }], isError: true };
      }

      // 2. Verify all products exist and belong to this org, collect prices
      const productPrices: Map<string, string> = new Map();
      for (const item of items) {
        const prod = await client.query(
          "SELECT product_id, list_price FROM public.products WHERE org_id = $1 AND product_id = $2",
          [orgId, item.productId]
        );
        if (prod.rows.length === 0) {
          return { content: [{ type: "text", text: "Product not found" }], isError: true };
        }
        productPrices.set(item.productId, prod.rows[0].list_price);
      }

      // 3. Generate collision-safe order_id matching existing format (ORD-XXXXXX)
      // Find max numeric suffix
      const maxOrder = await client.query(
        "SELECT order_id FROM public.orders WHERE org_id = $1 AND order_id LIKE 'ORD-%' ORDER BY order_id DESC LIMIT 1",
        [orgId]
      );
      let nextNum = 1;
      if (maxOrder.rows.length > 0) {
        const match = maxOrder.rows[0].order_id.match(/ORD-(\d+)/);
        if (match) nextNum = parseInt(match[1], 10) + 1;
      }
      const orderId = `ORD-${String(nextNum).padStart(5, '0')}`;

      // 4. Insert order
      await client.query(
        "INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ($1, $2, CURRENT_DATE, $3)",
        [orgId, orderId, customerId]
      );

      // 5. Insert order_items with copied unit_price
      for (const item of items) {
        const unitPrice = productPrices.get(item.productId)!;
        await client.query(
          "INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)",
          [orgId, orderId, item.productId, item.quantity, unitPrice]
        );
      }

      return { content: [{ type: "text", text: `Order ${orderId} created with ${items.length} item(s)` }], structuredContent: { orderId, itemCount: items.length } };
    });
  });

  return server;
}

/**
 * Escape a value for safe interpolation into HTML text and attribute values.
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Copy every Set-Cookie header from a Better Auth response onto our redirect response.
 */
function forwardSetCookies(target: Headers, source: Response): void {
  const sourceHeaders = source.headers as any;
  const cookies: string[] =
    typeof sourceHeaders.getSetCookie === "function" ? sourceHeaders.getSetCookie() : [];
  if (cookies.length > 0) {
    for (const cookie of cookies) target.append("Set-Cookie", cookie);
  } else {
    const single = source.headers.get("set-cookie");
    if (single) target.append("Set-Cookie", single);
  }
}

/**
 * Render the sign-in or sign-up form, carrying the pending OAuth query string
 * so the flow can resume after authentication.
 */
function renderAuthPage(opts: { mode: "sign-in" | "sign-up"; oauthQuery: string; error?: string | null; name?: string; email?: string }): Response {
  const isSignUp = opts.mode === "sign-up";
  const title = isSignUp ? "Create Account" : "Sign In";
  const subtitle = isSignUp ? "Create your Stockroom account" : "Sign in to your Stockroom account";
  const action = isSignUp ? "/sign-up" : "/sign-in";
  const otherHref = (isSignUp ? "/sign-in" : "/sign-up") + (opts.oauthQuery ? `?${opts.oauthQuery}` : "");
  const otherLabel = isSignUp ? "Already have an account? Sign in" : "Create an account";
  const submitLabel = isSignUp ? "Create Account" : "Sign In";

  const errorBlock = opts.error
    ? `<div class="error">${escapeHtml(opts.error)}</div>`
    : "";
  const nameField = isSignUp
    ? `<div class="form-group">
      <label>Name</label>
      <input type="text" name="name" required autocomplete="name" value="${escapeHtml(opts.name ?? "")}" />
    </div>`
    : "";

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title} - Stockroom MCP</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 400px; margin: 50px auto; padding: 20px; }
    .form-group { margin-bottom: 16px; }
    label { display: block; margin-bottom: 4px; font-weight: 500; }
    input { width: 100%; padding: 10px; border: 1px solid #d1d5db; border-radius: 4px; box-sizing: border-box; }
    button { width: 100%; padding: 12px; background: #3b82f6; color: white; border: none; border-radius: 4px; font-size: 16px; cursor: pointer; }
    button:hover { background: #2563eb; }
    .error { background: #fee2e2; color: #b91c1c; padding: 12px; border-radius: 4px; margin-bottom: 16px; font-size: 14px; }
    @media (prefers-color-scheme: dark) { body { background: #111827; color: #f9fafb; } input { background: #374151; border-color: #4b5563; color: #f9fafb; } .error { background: #7f1d1d; color: #fecaca; } }
  </style>
</head>
<body>
  <h1>${title}</h1>
  <p>${subtitle}</p>
  ${errorBlock}
  <form method="POST" action="${action}">
    <input type="hidden" name="oauth_query" value="${escapeHtml(opts.oauthQuery)}" />
    ${nameField}
    <div class="form-group">
      <label>Email</label>
      <input type="email" name="email" required autocomplete="email" value="${escapeHtml(opts.email ?? "")}" />
    </div>
    <div class="form-group">
      <label>Password</label>
      <input type="password" name="password" required autocomplete="${isSignUp ? "new-password" : "current-password"}" />
    </div>
    <button type="submit">${submitLabel}</button>
  </form>
  <p style="margin-top: 16px;"><a href="${otherHref}">${otherLabel}</a></p>
</body>
</html>`;

  return new Response(html, { status: opts.error ? 400 : 200, headers: { "Content-Type": "text/html" } });
}

/**
 * Read a JSON or text error message out of a failed Better Auth response.
 */
async function readAuthError(res: Response, fallback: string): Promise<string> {
  try {
    const data: any = await res.clone().json();
    return data?.message || data?.error?.message || data?.error || fallback;
  } catch {
    try {
      const text = (await res.clone().text()).trim();
      if (text) return text.slice(0, 300);
    } catch {
      // ignore
    }
    return fallback;
  }
}

/**
 * Create Better Auth instance with per-request env (D1 binding, secrets)
 */
function createAuth(env: Env, baseURL: string) {
  // CIMD fetch function - Workers-compatible fetch
  const fetchClientMetadataResource = async (input: URL | RequestInfo, init?: RequestInit): Promise<Response> => {
    const url = input instanceof URL ? input.toString() : typeof input === "string" ? input : input.url;
    const response = await fetch(url, {
      method: "GET",
      headers: {
        "Accept": "application/json",
        "User-Agent": "Mozilla/5.0 (compatible; BetterAuth/1.0; +https://better-auth.com)",
        ...init?.headers
      },
      redirect: "manual",
      ...init
    });
    // Return the response as-is (even if not OK) - CIMD plugin handles non-200 responses
    return response;
  };

  const mcpPlugin = mcp({ loginPage: "/sign-in", consentPage: "/consent", resource: `${baseURL}/mcp`, resources: [] });
  const cimdPlugin = cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" });

  const db = drizzle(env.DB as any);

  const auth = betterAuth({
    database: drizzleAdapter(db, { provider: "sqlite", schema, usePlural: false, camelCase: false, transaction: false } as any) as any,
    secret: (globalThis as any).process?.env?.BETTER_AUTH_SECRET || "change-this-to-a-secure-random-string",
    basePath: "/",
    baseURL: baseURL,
    emailAndPassword: {
      enabled: true,
      // No email delivery is configured in this step, so accounts are usable immediately.
      requireEmailVerification: false,
    },
    plugins: [
      mcpPlugin,
      cimdPlugin,
      jwt({}),
      organizationPlugin({ allowUserToCreateOrganization: async ({ user }: any) => true, creatorRole: "admin", teams: { enabled: false } }),
    ],
    disabledPaths: [],
    // Create a personal company when the user signs up using database hooks.
    // databaseHooks.user.create.after: after the user row is created, check if the user already
    // has a membership; if not, create an organization and membership with the
    // configured creatorRole (admin). databaseHooks.session.create.before: ensure
    // activeOrganizationId is set from the user's first membership before the session
    // becomes active. No hooks.after.user, no internalAdapter.api.
    databaseHooks: {
      user: {
        create: {
          after: async (newUser: any) => {
            try {
              // Drizzle lookup: check if user already has a membership
              const existing = await db
                .select({ id: member.id })
                .from(member)
                .where(eq(member.userId, newUser.id))
                .limit(1);
              if (existing[0]) return; // already has membership - skip (idempotent)

              // No membership: create org + membership via API
              // Use the organization plugin's createOrganization API.
              // userId is provided without a session (isSystemAction path).
              // Note: auth.api.createOrganization may not be typed; use any
              const authAny = auth as any;
              if (authAny.api?.createOrganization) {
                await authAny.api.createOrganization({
                  body: {
                    name: `Company ${newUser?.name || newUser.email}`,
                    slug: `company-${newUser.id}`,
                    userId: newUser.id
                  }
                });
              }
            } catch (err) {
              // Log but never block sign-up
              console.error("[hook] user.create.after failed:", err instanceof Error ? err.message : String(err));
            }
          }
        }
      },
      session: {
        create: {
          before: async (data: any, context: any) => {
            try {
              // Ensure activeOrganizationId is set from the user's first membership
              const existing = await db
                .select({ organizationId: member.organizationId })
                .from(member)
                .where(eq(member.userId, data.userId))
                .limit(1);
              if (existing[0] && !data.activeOrganizationId) {
                return { data: { ...data, activeOrganizationId: existing[0].organizationId } };
              }
              console.log("[hook] session.create.before: no membership found; activeOrganizationId will be resolved by /mcp handler");
            } catch (err) {
              console.error("[hook] session.create.before failed:", err instanceof Error ? err.message : String(err));
            }
            return { data };
          }
        }
      }
    }
  });

  return auth;
}

/**
 * Main request handler
 */
async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const baseURL = `${url.protocol}//${url.host}`;

  // Handle CORS preflight
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });

  // Handle custom pages BEFORE OAuth handler
  // Handle root page - simple status page
  if (url.pathname === "/") {
    return new Response(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Stockroom MCP Server</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 50px auto; padding: 20px; }
    .status { color: #22c55e; }
    .endpoint { background: #f3f4f6; padding: 10px; margin: 10px 0; border-radius: 4px; font-family: monospace; }
    @media (prefers-color-scheme: dark) { .endpoint { background: #374151; } }
  </style>
</head>
<body>
  <h1>Stockroom MCP Server</h1>
  <p class="status">✅ Server is running</p>
  <h2>Endpoints</h2>
  <div class="endpoint">GET /.well-known/oauth-authorization-server</div>
  <div class="endpoint">GET /.well-known/oauth-protected-resource</div>
  <div class="endpoint">GET /jwks</div>
  <div class="endpoint">POST /mcp (requires auth)</div>
  <div class="endpoint">GET /oauth2/authorize (OAuth flow)</div>
</body>
</html>`, {
      status: 200,
      headers: { "Content-Type": "text/html" }
    });
  }

  // Handle sign-in page (loginPage)
  if (request.method === "GET" && url.pathname === "/sign-in") {
    return renderAuthPage({ mode: "sign-in", oauthQuery: url.searchParams.toString() });
  }

  // Handle consent page (consentPage) - GET shows consent form
  if (request.method === "GET" && url.pathname === "/consent") {
    // Preserve the exact raw query string so Better Auth's HMAC signature validates when we round-trip it back on submit. Never reconstruct via URLSearchParams — re-encoding changes '+' / '%20' and breaks the sig.
    const rawQuery = new URL(request.url).search.slice(1);
    const params = new URLSearchParams(rawQuery);
    const clientId = params.get("client_id") || "Unknown";
    const scope = params.get("scope") || "";
    const redirectUri = params.get("redirect_uri") || "";
    const state = params.get("state") || "";
    return new Response(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Authorize Application - Stockroom MCP</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 500px; margin: 50px auto; padding: 20px; }
    .info { background: #f3f4f6; padding: 16px; border-radius: 8px; margin-bottom: 20px; }
    .scope { display: inline-block; background: #e5e7eb; padding: 4px 8px; border-radius: 4px; margin: 2px; font-size: 14px; }
    .btn-group { display: flex; gap: 12px; }
    button { padding: 12px 24px; border: none; border-radius: 4px; font-size: 16px; cursor: pointer; flex: 1; }
    .btn-approve { background: #22c55e; color: white; }
    .btn-deny { background: #ef4444; color: white; }
    .btn-approve:hover { background: #16a34a; }
    .btn-deny:hover { background: #dc2626; }
    @media (prefers-color-scheme: dark) { body { background: #111827; color: #f9fafb; } .info { background: #374151; } .scope { background: #4b5563; } }
  </style>
</head>
<body>
  <h1>Authorize Application</h1>
  <div class="info">
    <strong>Client ID:</strong> ${escapeHtml(clientId)}<br>
    <strong>Redirect URI:</strong> ${escapeHtml(redirectUri)}<br>
    <strong>Requested Scopes:</strong><br>
    ${scope.split(" ").map(s => `<span class="scope">${escapeHtml(s)}</span>`).join(" ")}
  </div>
  <form method="POST" action="/consent">
    <input type="hidden" name="oauth_query" value="${escapeHtml(rawQuery)}" />
    <div class="btn-group">
      <button type="submit" name="accept" value="true" class="btn-approve">Allow</button>
      <button type="submit" name="accept" value="false" class="btn-deny">Deny</button>
    </div>
  </form>
</body>
</html>`, {
      status: 200,
      headers: { "Content-Type": "text/html" }
    });
  }

  // Handle sign-up page
  if (request.method === "GET" && url.pathname === "/sign-up") {
    return renderAuthPage({ mode: "sign-up", oauthQuery: url.searchParams.toString() });
  }

  // Handle POST /sign-up (email+password registration)
  if (request.method === "POST" && url.pathname === "/sign-up") {
    const authInstance = createAuth(env, baseURL);
    const formData = await request.formData();
    const name = ((formData.get("name") as string) || "").trim();
    const email = ((formData.get("email") as string) || "").trim();
    const password = (formData.get("password") as string) || "";
    const oauthQuery = ((formData.get("oauth_query") as string) || "").trim();

    if (!name || !email || !password) {
      return renderAuthPage({ mode: "sign-up", oauthQuery, error: "Name, email and password are all required.", name, email });
    }

    const res = await (authInstance.api as any).signUpEmail({
      body: { name, email, password },
      headers: request.headers,
      asResponse: true,
    });

    if (!res.ok) {
      const message = await readAuthError(res, "Sign up failed. Please try again.");
      return renderAuthPage({ mode: "sign-up", oauthQuery, error: message, name, email });
    }

    // Account created and user is signed in: resume the OAuth flow.
    const next = oauthQuery ? `/oauth2/authorize?${oauthQuery}` : "/";
    const headers = new Headers({ Location: next });
    forwardSetCookies(headers, res);
    return new Response(null, { status: 302, headers });
  }
  if (request.method === "POST" && url.pathname === "/sign-up/verify") {
    const authInstance = createAuth(env, baseURL);
    const formData = await request.formData();
    const email = formData.get("email") as string;
    const otp = formData.get("otp") as string;

    if (!email || !otp) {
      return new Response("Email and OTP required", { status: 400 });
    }

    const result = await (authInstance.api as any).verifyEmailOTP({
      body: { email, otp },
    });

    if (result?.error) {
      return new Response(`Verification failed: ${result.error.message}`, { status: 400 });
    }

    return new Response(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Account Created - Stockroom MCP</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 400px; margin: 50px auto; padding: 20px; text-align: center; }
    .success { color: #22c55e; }
    @media (prefers-color-scheme: dark) { body { background: #111827; color: #f9fafb; } }
  </style>
</head>
<body>
  <h1 class="success">✅ Account Created Successfully</h1>
  <p>Your account is ready. You can now sign in.</p>
  <p><a href="/sign-in" style="color: #3b82f6;">Go to Sign In</a></p>
</body>
</html>`, {
      status: 200,
      headers: { "Content-Type": "text/html" }
    });
  }

  // OAuth paths handled by Better Auth
  const oauthPaths = [
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-protected-resource",
    "/.well-known/openid-configuration",
    "/oauth2/authorize",
    "/oauth2/token",
    "/oauth2/consent",
    "/oauth2/userinfo",
    "/oauth2/register",
    "/oauth2/introspect",
    "/oauth2/revoke",
    "/oauth2/jwks",
    "/jwks",
    "/error",
  ];

  // Handle POST /sign-in (email+password)
  if (request.method === "POST" && url.pathname === "/sign-in") {
    const authInstance = createAuth(env, baseURL);
    const formData = await request.formData();
    const email = ((formData.get("email") as string) || "").trim();
    const password = (formData.get("password") as string) || "";
    const oauthQuery = ((formData.get("oauth_query") as string) || "").trim();

    if (!email || !password) {
      return renderAuthPage({ mode: "sign-in", oauthQuery, error: "Email and password are required.", email });
    }

    const res = await (authInstance.api as any).signInEmail({
      body: { email, password },
      headers: request.headers,
      asResponse: true,
    });

    if (!res.ok) {
      const message = await readAuthError(res, "Sign in failed. Check your email and password.");
      return renderAuthPage({ mode: "sign-in", oauthQuery, error: message, email });
    }

    const next = oauthQuery ? `/oauth2/authorize?${oauthQuery}` : "/";
    const headers = new Headers({ Location: next });
    forwardSetCookies(headers, res);
    return new Response(null, { status: 302, headers });
  }
  if (request.method === "POST" && url.pathname === "/sign-in/verify") {
    const authInstance = createAuth(env, baseURL);
    const formData = await request.formData();
    const email = formData.get("email") as string;
    const otp = formData.get("otp") as string;

    if (!email || !otp) {
      return new Response("Email and OTP required", { status: 400 });
    }

    const result = await (authInstance.api as any).verifyEmailOTP({
      body: { email, otp },
    });

    if (result?.error) {
      return new Response(`Verification failed: ${result.error.message}`, { status: 400 });
    }

    // Successful sign-in - redirect to MCP or home
    return new Response(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Sign In Successful - Stockroom MCP</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 400px; margin: 50px auto; padding: 20px; text-align: center; }
    .success { color: #22c55e; }
    @media (prefers-color-scheme: dark) { body { background: #111827; color: #f9fafb; } }
  </style>
</head>
<body>
  <h1 class="success">✅ Sign In Successful</h1>
  <p>You are now signed in. You can use this server with your MCP client.</p>
  <p><a href="/mcp" style="color: #3b82f6;">Go to MCP endpoint</a></p>
</body>
</html>`, {
      status: 200,
      headers: { "Content-Type": "text/html" }
    });
  }

  // Handle POST /consent (Better Auth OAuth consent endpoint)
  if (request.method === "POST" && url.pathname === "/consent") {
    const authInstance = createAuth(env, baseURL);
    const formData = await request.formData();
    const accept = formData.get("accept") === "true";
    const oauthQuery = formData.get("oauth_query") as string;

    // Parse the OAuth query string to get client_id, etc.
    const params = new URLSearchParams(oauthQuery);
    const clientId = params.get("client_id") || "";

    // Get user session from cookie
    const cookieHeader = request.headers.get("cookie") || "";

    // Build body manually to avoid URLSearchParams.entries() issue
    // accept is already a boolean from the form comparison (line 651); keep it boolean
    const bodyParams: Record<string, unknown> = { accept, oauth_query: oauthQuery };
    // Use forEach to iterate over URLSearchParams
    params.forEach((value, key) => {
      // Only add non-accept fields; accept and oauth_query are set above
      if (key !== "accept" && key !== "oauth_query") bodyParams[key] = value;
    });

    // Forward to Better Auth's consent handler
    // Better Auth expects application/json for consent requests, and requires Origin header
    const consentRequest = new Request(`${baseURL}/oauth2/consent`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Origin": baseURL,
        "Cookie": cookieHeader,
      },
      body: JSON.stringify(bodyParams),
    });

    const response = await authInstance.handler(consentRequest);

    // Better Auth returns either a redirect response (3xx) or a JSON body
    // { redirect: true, url } for the consent result. Follow the redirect
    // automatically so the browser goes to the OAuth callback URL instead of
    // showing raw JSON.
    const status = response.status;
    const location = response.headers.get("location");
    if (status >= 300 && status < 400 && location) {
      const redirectResp = new Response(null, { status, headers: { location } });
      forwardSetCookies(redirectResp.headers, response);
      return withCORS(redirectResp);
    }

    try {
      const jsonBody = await resCloneBody(response);
      if (jsonBody && typeof jsonBody === "object" && (jsonBody as any).redirect === true && (jsonBody as any).url) {
        const redirectResp = new Response(null, { status: 302, headers: { Location: (jsonBody as any).url } });
        forwardSetCookies(redirectResp.headers, response);
        return withCORS(redirectResp);
      }
    } catch {
      // not JSON; fall through to return original response
    }

    return withCORS(response);
  }

function resCloneBody(resp: Response): Promise<any> {
  return resp.clone().json();
}

  // Handle OAuth paths via Better Auth
  const isOAuthPath = oauthPaths.some(path => url.pathname.startsWith(path));
  const isProtectedResourceMetadata = url.pathname.startsWith("/.well-known/oauth-protected-resource");

  if (isOAuthPath) {
    const authInstance = createAuth(env, baseURL);

    // Protected resource metadata is handled by mcp plugin's onRequest
    if (isProtectedResourceMetadata) {
      // @ts-ignore - mcp plugin adds onRequest
      if (authInstance.onRequest && typeof authInstance.onRequest === "function") {
        // @ts-ignore
        const result = await authInstance.onRequest(request);
        if (result?.response) return withCORS(result.response);
      }
    }

    try {
      // All other OAuth endpoints via router (auth.handler)
      // @ts-ignore - auth.handler exists
      if (authInstance.handler && typeof authInstance.handler === "function") {
        const response = await authInstance.handler(request);
        return withCORS(response);
      }
      return new Response("OAuth handler not available", { status: 500 });
    } catch (error) {
      const err = error as Error;
      console.error("OAuth handler exception:", err.message);
      console.error("Stack:", err.stack);
      return new Response("Internal Server Error", { status: 500 });
    }
  }

  // Route /mcp through MCP server with auth protection
  if (url.pathname === "/mcp") {
    const authInstance = createAuth(env, baseURL);
    const expectedAud = `${baseURL}/mcp`;

    // Protect /mcp using requireMcpAuth from the @better-auth/mcp plugin.
    // This handles JWKS fetching, token verification (signature, issuer, audience, expiry),
    // and returns the verified JWT payload to our handler.
    // Must pass resource=expectedAud because tokens were issued with that audience.
    const handler = requireMcpAuth(authInstance, async (request, accessTokenClaims) => {
      // accessTokenClaims is the verified JWT payload
      // Get userId from the 'sub' claim
      const userId = accessTokenClaims.sub as string | null;

      // Get orgId and role from fresh membership lookup
      let orgId: string | null = null;
      let role: string = "member";

      if (userId) {
        const db = drizzle(env.DB as any);
        const existingMember = await db
          .select({ organizationId: member.organizationId, role: member.role })
          .from(member)
          .where(eq(member.userId, userId))
          .limit(1);
        const mem = existingMember[0];
        if (mem) {
          orgId = mem.organizationId;
          role = mem.role || "member";
        }
      }

      // If no membership, return 403 before createServer
      if (!orgId) {
        return withCORS(new Response(JSON.stringify({
          error: "forbidden",
          error_description: "User has no company membership",
        }), {
          status: 403,
          headers: {
            "Content-Type": "application/json",
            "WWW-Authenticate": `Bearer resource_metadata="${baseURL}/.well-known/oauth-protected-resource/mcp"`,
          },
        }));
      }

      // Create MCP server with auth context
      const server = createServer(env, { userId: userId as string, orgId: orgId as string, role });
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await server.connect(transport);
      const resp = await transport.handleRequest(request);
      return resp;
    }, { resource: expectedAud });

    try {
      return await handler(request);
    } catch (error) {
      // requireMcpAuth throws on verification failure (401)
      throw error;
    }
  }

  return new Response("Not found", { status: 404 });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handleRequest(request, env);
    } catch (error) {
      console.error("Uncaught handler error:", error);
      return new Response(JSON.stringify({ error: "internal_server_error", message: error instanceof Error ? error.message : String(error) }), {
        status: 500,
        headers: { "Content-Type": "application/json", ...corsHeaders },
      });
    }
  },
};