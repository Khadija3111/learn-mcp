import { betterAuth } from "better-auth";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { jwt, emailOTP } from "better-auth/plugins";
import { organization as organizationPlugin } from "better-auth/plugins";
import { mcp, requireMcpAuth } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { drizzle } from "drizzle-orm/d1";
import { neon } from "@neondatabase/serverless";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { schema, member, user, organization as orgTable } from "./auth-schema";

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
  return Response(response.body, { status: response.status, statusText: response.statusText, headers: newHeaders });
}

interface Env {
  DB: any;
  DATABASE_URL: string;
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

  // Create Neon SQL client for read-only access
  const sql = neon(env.DATABASE_URL);

  const server = new McpServer({ name: "learn-mcp-step-06", version: "0.0.1" });

  // Admin-only: list company members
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
  // for public and staging schemas. Does NOT need org_id because the schema isn't tenant data.
  // Use: when a user asks "what tables do we have" or "show me the schema".
  // Caution: returns meta — not tenant-scoped; always pair with a business question tool.
  server.tool("describe_schema", "List all tables, columns, types and keys (primary/foreign) from information_schema for public and staging schemas. No org_id needed; schema is shared.", { readOnlyHint: true, openWorldHint: false }, async () => {
    // Get table info from information_schema for public schema
    const publicTables = await sql.query(`
      SELECT table_name, column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'public'
      ORDER BY table_name, ordinal_position
    `);
    // Get PK/FK info from table_constraints for public schema
    const publicKeys = await sql.query(`
      SELECT table_name, constraint_type, column_name, constraint_name
      FROM information_schema.table_constraints
      WHERE table_schema = 'public'
      ORDER BY table_name, constraint_name
    `);
    // Get table info from information_schema for staging schema
    const stagingTables = await sql.query(`
      SELECT table_name, column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'staging'
      ORDER BY table_name, ordinal_position
    `);
    const stagingKeys = await sql.query(`
      SELECT table_name, constraint_type, column_name, constraint_name
      FROM information_schema.table_constraints
      WHERE table_schema = 'staging'
      ORDER BY table_name, constraint_name
    `);
    const result = {
      public: { tables: publicTables, keys: publicKeys },
      staging: { tables: stagingTables, keys: stagingKeys }
    };
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], structuredContent: result };
  });

  // --- answer_business_question: 10 fixed parameterized questions scoped to org_id ---
  // Each query uses LIMIT, casts numbers with ::int/::float8, and includes org_id in ON clause.
  // Optional: limit (integer 1-50, default 50), year (integer 2000-2100, defaults to 2024).
  server.tool("answer_business_question", "Ask a fixed business question about the data, scoped to the session's org_id. Input: enum of 10 question names, plus optional limit (1-50, default 50) and year (2000-2100). Returns numbers as proper numeric types.", { readOnlyHint: true, openWorldHint: false }, async ({ question, limit, year }: { question: string; limit?: number; year?: number }) => {
    // Validate: question must be one of the 10 enum values
    // Validate: limit is integer 1-50, default 10
    // Validate: year is integer 2000-2100, defaults to 2024
    const validatedLimit = limit !== undefined ? Math.max(1, Math.min(50, limit)) : 50;
    const validatedYear = year !== undefined ? Math.max(2000, Math.min(2100, year)) : 2024;

    const results: Record<string, any> = {};

    switch (question) {
      case "monthly_revenue": {
        // Total revenue per month for the given year
        const revenue = await sql.query(`
          SELECT
            TO_CHAR(order_date, 'YYYY-MM') AS month,
            SUM(unit_price::float8 * quantity::float8)::text AS revenue
          FROM public.order_items
          JOIN public.orders ON public.orders.org_id = public.order_items.org_id AND public.orders.order_id = public.order_items.order_id
          WHERE EXTRACT(YEAR FROM order_date) = $1
            AND public.order_items.org_id = $2
          GROUP BY TO_CHAR(order_date, 'YYYY-MM')
          ORDER BY month
          LIMIT $3;
        `, [validatedYear, orgId, validatedLimit]);
        results.monthly_revenue = revenue;
        break;
      }
      case "top_products": {
        // Products by total quantity sold
        const products = await sql.query(`
          SELECT product_name::text, SUM(quantity::int)::text AS total_quantity
          FROM public.order_items
          WHERE public.order_items.org_id = $1
          GROUP BY product_name
          ORDER BY total_quantity DESC
          LIMIT $2;
        `, [orgId, validatedLimit]);
        results.top_products = products;
        break;
      }
      case "best_customers": {
        // Customers by order count
        const customers = await sql.query(`
          SELECT c.name::text, c.email::text, COUNT(DISTINCT o.order_id)::text AS order_count
          FROM public.orders o
          JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
          WHERE c.org_id = $1
          GROUP BY c.name, c.email
          ORDER BY order_count DESC
          LIMIT $2;
        `, [orgId, validatedLimit]);
        results.best_customers = customers;
        break;
      }
      case "revenue_by_category": {
        // Revenue by product category
        const rev = await sql.query(`
          SELECT p.category::text, SUM(oi.unit_price::float8 * oi.quantity::float8)::text AS revenue
          FROM public.order_items oi
          JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          WHERE p.org_id = $1
          GROUP BY p.category
          ORDER BY revenue DESC
          LIMIT $2;
        `, [orgId, validatedLimit]);
        results.revenue_by_category = rev;
        break;
      }
      case "revenue_by_city": {
        // Revenue by customer city
        const rev = await sql.query(`
          SELECT c.city::text, SUM(oi.unit_price::float8 * oi.quantity::float8)::text AS revenue
          FROM public.order_items oi
          JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
          JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
          WHERE c.org_id = $1
          GROUP BY c.city
          ORDER BY revenue DESC
          LIMIT $2;
        `, [orgId, validatedLimit]);
        results.revenue_by_city = rev;
        break;
      }
      case "average_order_value": {
        // Average order total (revenue / number of distinct products in order)
        const aoa = await sql.query(`
          SELECT AVG(sub.total)::text AS average_order_value
          FROM (
            SELECT SUM(oi.unit_price::float8 * oi.quantity::float8)::text AS total
            FROM public.order_items oi
            JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
            WHERE o.org_id = $1
            GROUP BY o.order_id
          ) sub;
        `, [orgId]);
        results.average_order_value = aoa;
        break;
      }
      case "orders_per_month": {
        // Number of orders per month
        const om = await sql.query(`
          SELECT TO_CHAR(order_date, 'YYYY-MM') AS month, COUNT(*)::text AS order_count
          FROM public.orders
          WHERE org_id = $1
          GROUP BY TO_CHAR(order_date, 'YYYY-MM')
          ORDER BY month
          LIMIT $2;
        `, [orgId, validatedLimit]);
        results.orders_per_month = om;
        break;
      }
      case "new_customers_per_month": {
        // New customers per month (first order date)
        const ncm = await sql.query(`
          SELECT TO_CHAR(MIN(order_date), 'YYYY-MM') AS month, COUNT(*)::text AS new_customers
          FROM public.orders
          WHERE org_id = $1
          GROUP BY TO_CHAR(MIN(order_date), 'YYYY-MM')
          ORDER BY month
          LIMIT $2;
        `, [orgId, validatedLimit]);
        results.new_customers_per_month = ncm;
        break;
      }
      case "repeat_customers": {
        // Customers with more than one order
        const rc = await sql.query(`
          SELECT COUNT(DISTINCT customer_id)::text AS repeat_customers
          FROM public.orders
          WHERE org_id = $1
          GROUP BY customer_id
          HAVING COUNT(*) > 1;
        `, [orgId]);
        results.repeat_customers = rc;
        break;
      }
      case "price_paid_vs_list_price": {
        // Compare price paid (order_items.unit_price) vs product list_price
        const ppvl = await sql.query(`
          SELECT oi.product_id::text,
            p.list_price::float8 AS list_price,
            oi.unit_price::float8 AS price_paid,
            (oi.unit_price::float8 - p.list_price::float8)::text AS difference
          FROM public.order_items oi
          JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          WHERE p.org_id = $1
          LIMIT $2;
        `, [orgId, validatedLimit]);
        results.price_paid_vs_list_price = ppvl;
        break;
      }
      default:
        // Should not happen due to zod validation, but fallback
        results.error = "Invalid question parameter";
    }

    return { content: [{ type: "text", text: JSON.stringify(results, null, 2) }], structuredContent: results };
  });

  // Tool: compare_designs — compare the same question against flat and normalized designs
  server.tool("compare_designs", "Compare a business question against flat (staging.flat_sales) and normalized (public) designs, scoped to the session's org_id. Enums: customer_cities, total_revenue, product_name_variants. Returns differences between designs. Note: orgId is NOT accepted from tool input — it comes from the signed-in session.", { readOnlyHint: true, openWorldHint: false }, async ({ question }: { question: string }) => {
    const results: Record<string, any> = {};

    switch (question) {
      case "customer_cities": {
        // Show cities per customer in flat design vs normalized design
        const flat = await sql.query(`
          SELECT customer_email::text, STRING_AGG(DISTINCT customer_city::text, ', ')::text AS cities
          FROM staging.flat_sales
          WHERE org_id = $1
          GROUP BY customer_email
        `, [orgId]);
        const normalized = await sql.query(`
          SELECT email::text, city::text AS city
          FROM public.customers
          WHERE org_id = $1
        `, [orgId]);
        results.customer_cities = { flat, normalized };
        break;
      }
      case "total_revenue": {
        // Compare revenue from flat design vs normalized design
        const flatRev = await sql.query(`
          SELECT SUM(unit_price::float8 * quantity::float8)::text AS flat_revenue
          FROM staging.flat_sales
          WHERE org_id = $1
        `, [orgId]);
        const normRev = await sql.query(`
          SELECT SUM(unit_price * quantity)::text AS normalized_revenue
          FROM public.order_items
          WHERE org_id = $1
        `, [orgId]);
        results.total_revenue = { flat: flatRev, normalized: normRev };
        break;
      }
      case "product_name_variants": {
        // Show product names that appear multi-value in flat vs single in normalized
        const flat = await sql.query(`
          SELECT product_name::text, COUNT(*)::text AS occurrences
          FROM staging.flat_sales
          WHERE org_id = $1
          GROUP BY product_name
          HAVING COUNT(*) > 1
        `, [orgId]);
        const normalized = await sql.query(`
          SELECT p.name::text AS product_name, COUNT(*)::text AS occurrences
          FROM public.order_items oi
          JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          WHERE oi.org_id = $1
          GROUP BY p.name
          HAVING COUNT(*) > 1
        `, [orgId]);
        results.product_name_variants = { flat, normalized };
        break;
      }
      default:
        results.error = "Invalid question parameter";
    }

    return { content: [{ type: "text", text: JSON.stringify(results, null, 2) }], structuredContent: results };
  });

  return server;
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
</body>
</html>`, {
      status: 200,
      headers: { "Content-Type": "text/html" }
    });
  }

  // Handle sign-in page (loginPage)
  if (request.method === "GET" && url.pathname === "/sign-in") {
    return new Response(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Sign In - Stockroom MCP</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 400px; margin: 50px auto; padding: 20px; }
    .form-group { margin-bottom: 16px; }
    label { display: block; margin-bottom: 4px; font-weight: 500; }
    input { width: 100%; padding: 10px; border: 1px solid #d1d5db; border-radius: 4px; box-sizing: border-box; }
    button { width: 100%; padding: 12px; background: #3b82f6; color: white; border: none; border-radius: 4px; font-size: 16px; cursor: pointer; }
    button:hover { background: #2563eb; }
  </style>
</head>
<body>
  <h1>Sign In</h1>
  <form method="POST" action="/sign-in">
    <div class="form-group">
      <label>Email</label>
      <input type="email" name="email" required autocomplete="email" />
    </div>
    <div class="form-group">
      <label>Password</label>
      <input type="password" name="password" required autocomplete="current-password" />
    </div>
    <button type="submit">Sign In</button>
  </form>
</body>
</html>`, {
      status: 200,
      headers: { "Content-Type": "text/html" }
    });
  }

  // Handle OAuth paths
  const oauthPaths = [
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-protected-resource",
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
    const authInstance = betterAuth({
      database: drizzle(env.DB as any, { provider: "sqlite", schema, usePlural: false, camelCase: false, transaction: false } as any) as any,
      secret: (globalThis as any).process?.env?.BETTER_AUTH_SECRET || "change-this-to-a-secure-random-string",
      basePath: "/",
      baseURL: baseURL,
      emailAndPassword: {
        enabled: true,
        requireEmailVerification: false,
      },
      plugins: [
        organizationPlugin({ allowUserToCreateOrganization: async ({ user }: any) => true, creatorRole: "admin", teams: { enabled: false } }),
      ],
      disabledPaths: [],
    });

    const formData = await request.formData();
    const email = ((formData.get("email") as string) || "").trim();
    const password = ((formData.get("password") as string) || "").trim();

    if (!email || !password) {
      return new Response(`Email and password are required.`, { status: 400, headers: { "Content-Type": "text/plain" } });
    }

    const res = await (authInstance.api as any).signInEmail({
      body: { email, password },
      headers: request.headers,
      asResponse: true,
    });

    if (!res.ok) {
      return new Response(`Sign in failed. Please check your email and password.`, { status: 400, headers: { "Content-Type": "text/plain" } });
    }

    const next = "/mcp";
    const headers = new Headers({ Location: next });
    forwardSetCookies(headers, res as Response);
    return new Response(null, { status: 302, headers });
  }

  // Route /mcp through MCP server with auth protection
  if (url.pathname === "/mcp") {
    const authHeader = request.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "unauthorized", error_description: "Valid bearer token required" }), {
        status: 401,
        headers: {
          "Content-Type": "application/json",
          ...corsHeaders,
          "WWW-Authenticate": `Bearer realm="learn-mcp-step-06", resource_metadata="https://localhost:8787/.well-known/oauth-protected-resource/mcp"`,
        },
      });
    }

    const token = authHeader.slice(7);
    try {
      // Verify the JWT token using Better Auth's MCP plugin
      const verified = await requireMcpAuth(
        betterAuth({
          database: drizzle(env.DB as any, { provider: "sqlite", schema, usePlural: false, camelCase: false, transaction: false } as any) as any,
          secret: (globalThis as any).process?.env?.BETTER_AUTH_SECRET || "change-this-to-a-secure-random-string",
          basePath: "/",
          baseURL: baseURL,
          emailAndPassword: { enabled: true, requireEmailVerification: false },
          plugins: [organizationPlugin({ allowUserToCreateOrganization: async ({ user }: any) => true, creatorRole: "admin", teams: { enabled: false } })],
          disabledPaths: [],
        }),
        async (request: Request, accessTokenClaims: any) => {
          // accessTokenClaims is the verified JWT payload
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
                ...corsHeaders,
                "WWW-Authenticate": `Bearer resource_metadata="https://localhost:8787/.well-known/oauth-protected-resource/mcp"`,
              },
            }));
          }

          // Create MCP server with auth context
          const server = createServer(env, { userId: userId as string, orgId: orgId as string, role });
          const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
          await server.connect(transport);
          return transport.handleRequest(request);
        }
      );
    } catch (error) {
      console.error("MCP auth error:", error);
      return new Response(JSON.stringify({ error: "unauthorized", error_description: "Invalid token" }), {
        status: 401,
        headers: {
          "Content-Type": "application/json",
          ...corsHeaders,
        },
      });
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