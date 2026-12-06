import { betterAuth } from "better-auth";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { jwt, organization, emailOTP } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";
import { schema } from "./auth-schema";

/**
 * CORS headers for public metadata endpoints
 */
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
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

interface KVNamespace {
  get(key: string, type?: "text" | "json" | "arrayBuffer" | "stream"): Promise<string | object | ArrayBuffer | ReadableStream | null>;
  put(key: string, value: string | ArrayBuffer | ReadableStream, options?: { expiration?: number; expirationTtl?: number; metadata?: unknown }): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<{ keys: Array<{ name: string; expiration?: number; metadata?: unknown }>; list_complete: boolean; cursor?: string }>;
}

interface Env {
  NOTES: KVNamespace;
  DB: any;
}

interface NoteRecord { id: string; title: string; content: string; createdAt: string; tag?: string; }

interface AuthContext {
  userId: string;
  orgId: string | null;
  role: string;
}

/**
 * Factory function that creates a fresh McpServer instance for each request with auth context.
 * Notes are scoped per-user within an organization: org:${orgId}:user:${userId}:note:<noteId>
 */
function createServer(env: Env, auth: AuthContext) {
  const { userId, orgId, role } = auth;
  const notePrefix = `org:${orgId}:user:${userId}:note:`;
  const noteListPrefix = `org:${orgId}:user:${userId}:note:`;

  const server = new McpServer({ name: "learn-mcp-step-04", version: "0.0.1" });

  server.tool("list_notes", "List all saved notes with their IDs and titles. Use this to see what notes exist before reading or deleting.", {}, { readOnlyHint: true, openWorldHint: false, title: "List Notes" }, async () => {
    const notes: Array<{ id: string; title: string; tag?: string }> = [];
    const result = await env.NOTES.list({ prefix: noteListPrefix });
    for (const key of result.keys) {
      const note = await env.NOTES.get(key.name, "json");
      if (note && typeof note === "object" && "title" in note) {
        const noteData = note as { title: string; tag?: string; content?: string; id?: string };
        notes.push({ id: key.name.replace(notePrefix, ""), title: noteData.title, tag: noteData.tag });
      }
    }
    return { content: [{ type: "text", text: notes.length === 0 ? "No notes found. Use create_note to add one." : `Found ${notes.length} note(s):\n` + notes.map(n => `- ${n.id}: ${n.title}${n.tag ? ` [${n.tag}]` : ""}`).join("\n") }], structuredContent: { notes } };
  });

  server.tool("get_note", "Get the full content of a note by its ID. Use list_notes first to find the note ID.", { id: z.string().min(1).max(100).describe("The ID of the note to retrieve") }, { readOnlyHint: true, openWorldHint: false, title: "Get Note" }, async ({ id }) => {
    const key = notePrefix + id; const note = await env.NOTES.get(key, "json");
    if (!note || typeof note !== "object" || !("title" in note)) return { content: [{ type: "text", text: `Note "${id}" not found. Use list_notes to see available notes.` }], isError: true };
    const noteData = note as { title: string; tag?: string; content?: string };
    return { content: [{ type: "text", text: `Note: ${noteData.title}${noteData.tag ? ` [${noteData.tag}]` : ""}\n\n${noteData.content}` }] };
  });

  server.tool("create_note", "Create a new note with a title, content, and optional tag. Returns the new note's ID.", { title: z.string().min(1).max(200).describe("Title of the note (max 200 characters)"), content: z.string().min(1).max(10000).describe("Content of the note (max 10,000 characters)"), tag: z.string().max(50).optional().describe("Optional tag for categorizing the note (max 50 characters)") }, { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: "Create Note" }, async ({ title, content, tag }) => { const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`; const key = notePrefix + id; const note: NoteRecord = { id, title, content, createdAt: new Date().toISOString(), tag }; await env.NOTES.put(key, JSON.stringify(note)); server.sendResourceListChanged(); return { content: [{ type: "text", text: `Created note "${title}" with ID: ${id}${tag ? ` [${tag}]` : ""}` }], structuredContent: { id, title, content, createdAt: note.createdAt, tag } }; });

  server.tool("delete_note", "Permanently delete a note by its ID. This action cannot be undone.", { id: z.string().min(1).max(100).describe("The ID of the note to delete") }, { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false, title: "Delete Note" }, async ({ id }) => { const key = notePrefix + id; const note = await env.NOTES.get(key, "json"); if (!note || typeof note !== "object" || !("title" in note)) return { content: [{ type: "text", text: `Note "${id}" not found. Use list_notes to see available notes.` }], isError: true }; const noteData = note as NoteRecord; await env.NOTES.delete(key); return { content: [{ type: "text", text: `Deleted note "${noteData.title}" (ID: ${id})` }] }; });

  // Admin-only: list company members
  server.tool("list_company_members", "List all members in the current user's company. Admin only.", {}, { readOnlyHint: true, openWorldHint: false, title: "List Company Members" }, async () => {
    if (role !== "admin") {
      return { content: [{ type: "text", text: "Forbidden: Only company admins can list members." }], isError: true };
    }
    const db = (env.DB as any);
    const members = await db.selectFrom("member")
      .innerJoin("user", "user.id", "member.userId")
      .select(["member.userId", "user.name", "user.email", "member.role", "member.createdAt"])
      .where("member.organizationId", "=", orgId)
      .execute();
    return { content: [{ type: "text", text: `Company members (${members.length}):\n` + members.map((m: any) => `- ${m.name} (${m.email}) — ${m.role}`).join("\n") }], structuredContent: { members } };
  });

  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const resources: Array<{ uri: string; name: string; title?: string; description?: string; mimeType?: string }> = [];
        const result = await env.NOTES.list({ prefix: noteListPrefix });
        for (const key of result.keys) {
          const note = await env.NOTES.get(key.name, "json");
          if (note && typeof note === "object" && "title" in note) {
            const noteData = note as NoteRecord;
            const id = key.name.replace(notePrefix, "");
            resources.push({
              uri: `note://${id}`,
              name: noteData.title,
              title: noteData.title,
              description: noteData.content?.slice(0, 100) + (noteData.content?.length > 100 ? "..." : ""),
              mimeType: "text/plain",
            });
          }
        }
        return { resources };
      },
    }),
    { title: "Note", description: "A saved note", mimeType: "text/plain" },
    async (uri: URL, variables: any) => {
      const id = variables.id as string;
      const key = notePrefix + id;
      const note = await env.NOTES.get(key, "json");
      if (!note || typeof note !== "object" || !("title" in note)) throw new Error(`Note "${id}" not found`);
      const noteData = note as NoteRecord;
      return { contents: [{ uri: uri.href, mimeType: "text/plain", text: `${noteData.title}${noteData.tag ? ` [${noteData.tag}]` : ""}\n\n${noteData.content}` }] };
    }
  );

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize Notes",
      description: "Generate a summary of all notes, optionally filtered by tag",
      argsSchema: { tag: z.string().optional().describe("Optional tag to filter notes by") },
    },
    ({ tag }: any) => {
      const tagText = tag ? ` with tag "${tag}"` : "";
      const text = "Summarize my notes" + tagText + ". Use the list_notes and get_note tools to retrieve the notes, and attach relevant notes as resources (note://{id}) to provide full context.";
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text,
            },
          },
        ],
      };
    }
  );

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
      organization({ allowUserToCreateOrganization: async ({ user }: any) => true, creatorRole: "member", dynamicAccessControl: { enabled: true, maximumRolesPerOrganization: 10 }, teams: { enabled: false } }),
    ],
    disabledPaths: [],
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
    const rawQuery = request.url.includes("?") ? request.url.split("?")[1] : "";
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
    <strong>Client ID:</strong> ${clientId}<br>
    <strong>Requested Scopes:</strong><br>
    ${scope.split(" ").map(s => `<span class="scope">${s}</span>`).join(" ")}
  </div>
  <form method="POST" action="/consent">
    <input type="hidden" name="oauth_query" value="${oauthQuery}" />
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
    const bodyParams: Record<string, string> = { accept: accept.toString() };
    // Use forEach to iterate over URLSearchParams
    params.forEach((value, key) => {
      bodyParams[key] = value;
    });

    // Forward to Better Auth's consent handler
    const consentRequest = new Request(`${baseURL}/oauth2/consent`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Cookie": cookieHeader,
      },
      body: new URLSearchParams(bodyParams),
    });

    const response = await authInstance.handler(consentRequest);
    return withCORS(response);
  }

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
      console.error("OAuth handler exception:", error.message);
      console.error("Stack:", error.stack);
      return new Response("Internal Server Error", { status: 500 });
    }
  }

  // Route /mcp through MCP server with auth protection
  if (url.pathname === "/mcp") {
    const authInstance = createAuth(env, baseURL);
    const expectedAud = `${baseURL}/mcp`;

    // Verify bearer token from Authorization header
    const authHeader = request.headers.get("Authorization");
    let userId: string | null = null;
    let orgId: string | null = null;
    let role: string = "member";

    if (authHeader?.startsWith("Bearer ")) {
      const token = authHeader.slice(7);
      try {
        // @ts-ignore - verifyToken is on the auth instance
        const verified = await authInstance.api.verifyToken({ token });
        if (verified?.user) {
          // Validate token audience (aud) — must contain the MCP resource URL
          const tokenAud = verified.token?.aud;
          const audValid = Array.isArray(tokenAud)
            ? tokenAud.includes(expectedAud)
            : tokenAud === expectedAud;
          if (!audValid) {
            // Token not issued for this resource
            userId = null;
          } else {
            userId = verified.user.id;

            // Get orgId from session's activeOrganizationId (set during OAuth flow when user chose company)
            if (verified.session?.activeOrganizationId) {
              orgId = verified.session.activeOrganizationId;
            }

            // ALWAYS do fresh membership lookup for (userId, orgId) to get current role
            // This runs on every request — no cached/stale role
            if (orgId && userId) {
              const db = (env.DB as any);
              const member = await db.selectFrom("member")
                .select(["organizationId", "role"])
                .where("userId", "=", userId)
                .where("organizationId", "=", orgId)
                .executeTakeFirst();
              if (member) {
                orgId = member.organizationId;
                role = member.role || "member";
              } else {
                // User not a member of this org anymore — token invalid for this resource
                userId = null;
              }
            }
          }
        }
      } catch (e) {
        // Invalid/expired token - will return 401 below
      }
    }

    // If no valid token, return 401 with discovery info
    if (!userId) {
      return withCORS(new Response(JSON.stringify({
        error: "unauthorized",
        error_description: "Valid bearer token required. See /.well-known/oauth-protected-resource for authorization server details.",
      }), {
        status: 401,
        headers: {
          "Content-Type": "application/json",
          "WWW-Authenticate": `Bearer realm="${baseURL}", resource_metadata="${baseURL}/.well-known/oauth-protected-resource"`,
        },
      }));
    }

    // Create server with auth context
    const server = createServer(env, { userId, orgId: orgId!, role });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    return transport.handleRequest(request);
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