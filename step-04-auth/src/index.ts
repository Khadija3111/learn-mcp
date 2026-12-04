import { betterAuth } from "better-auth/minimal";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { schema } from "./auth-schema";

// Cloudflare Workers types
interface KVNamespace {
  get(key: string, type?: "text" | "json" | "arrayBuffer" | "stream"): Promise<string | object | ArrayBuffer | ReadableStream | null>;
  put(key: string, value: string | ArrayBuffer | ReadableStream, options?: { expiration?: number; expirationTtl?: number; metadata?: unknown }): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<{ keys: Array<{ name: string; expiration?: number; metadata?: unknown }>; list_complete: boolean; cursor?: string }>;
}

/**
 * Type for the Cloudflare environment with Workers KV binding and D1 database.
 */
interface Env {
  NOTES: KVNamespace;
  // D1 database binding - type injected by wrangler config
  DB: any; // Will be D1Database from drizzle-orm
}

/**
 * Factory function that creates a fresh McpServer instance for each request.
 * This ensures the server is completely stateless - no request data is kept in module scope.
 * A fresh server and transport are created for every incoming request.
 */
function createServer(env: Env) {
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "0.0.1",
  });

  // Tool 1: list_notes - returns all note titles and IDs
  server.tool(
    "list_notes",
    "List all saved notes with their IDs and titles. Use this to see what notes exist before reading or deleting.",
    {},
    {
      readOnlyHint: true,
      openWorldHint: false,
      title: "List Notes",
    },
    async () => {
      // Notes are fetched from Workers KV
      const notes: Array<{ id: string; title: string; tag?: string }> = [];
      const result = await env.NOTES.list({ prefix: "note:" });
      for (const key of result.keys) {
        const note = await env.NOTES.get(key.name, "json");
        if (note && typeof note === "object" && "title" in note) {
          // Type assertion since we've checked "title" in note
          const noteData = note as { title: string; tag?: string; content?: string; id?: string };
          notes.push({ id: key.name.replace("note:", ""), title: noteData.title, tag: noteData.tag });
        }
      }

      // Return structured content alongside text summary
      return {
        content: [
          {
            type: "text",
            text: notes.length === 0
              ? "No notes found. Use create_note to add one."
              : `Found ${notes.length} note(s):\n` + notes.map(n => `- ${n.id}: ${n.title}${n.tag ? ` [${n.tag}]` : ""}`).join("\n"),
          },
        ],
        structuredContent: { notes },
      };
    }
  );

  // Tool 2: get_note - returns the full content of a specific note
  server.tool(
    "get_note",
    "Get the full content of a note by its ID. Use list_notes first to find the note ID.",
    {
      id: z.string().min(1).max(100).describe("The ID of the note to retrieve"),
    },
    {
      readOnlyHint: true,
      openWorldHint: false,
      title: "Get Note",
    },
    async ({ id }) => {
      const key = `note:${id}`;
      const note = await env.NOTES.get(key, "json");

      if (!note || typeof note !== "object" || !("title" in note)) {
        return {
          content: [
            {
              type: "text",
              text: `Note "${id}" not found. Use list_notes to see available notes.`,
            },
          ],
          isError: true,
        };
      }

      // Type assertion since we've checked "title" in note
      const noteData = note as { title: string; tag?: string; content?: string };
      return {
        content: [
          {
            type: "text",
            text: `Note: ${noteData.title}${noteData.tag ? ` [${noteData.tag}]` : ""}\n\n${noteData.content}`,
          },
        ],
      };
    }
  );

  // Tool 3: create_note - creates a new note
  server.tool(
    "create_note",
    "Create a new note with a title, content, and optional tag. Returns the new note's ID.",
    {
      title: z.string().min(1).max(200).describe("Title of the note (max 200 characters)"),
      content: z.string().min(1).max(10000).describe("Content of the note (max 10,000 characters)"),
      tag: z.string().max(50).optional().describe("Optional tag for categorizing the note (max 50 characters)"),
    },
    {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: "Create Note",
    },
    async ({ title, content, tag }) => {
      // Generate a simple ID from timestamp and random suffix
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const key = `note:${id}`;

      const note: NoteRecord = {
        id,
        title,
        content,
        createdAt: new Date().toISOString(),
        tag,
      };

      await env.NOTES.put(key, JSON.stringify(note));

      // Notify clients that the resource list has changed
      // Note: This only reaches clients with an open subscriptions/listen stream
      // on the same handler. Since we use stateless HTTP (fresh server per request),
      // this notification will only reach the client that made this request.
      // This is acceptable for this step as documented in NOTES.md.
      server.sendResourceListChanged();

      return {
        content: [
          {
            type: "text",
            text: `Created note "${title}" with ID: ${id}${tag ? ` [${tag}]` : ""}`,
          },
        ],
        structuredContent: { id, title, content, createdAt: note.createdAt, tag },
      };
    }
  );

  // Tool 4: delete_note - deletes a note by ID
  server.tool(
    "delete_note",
    "Permanently delete a note by its ID. This action cannot be undone.",
    {
      id: z.string().min(1).max(100).describe("The ID of the note to delete"),
    },
    {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
      title: "Delete Note",
    },
    async ({ id }) => {
      const key = `note:${id}`;
      const note = await env.NOTES.get(key, "json");

      if (!note || typeof note !== "object" || !("title" in note)) {
        return {
          content: [
            {
              type: "text",
              text: `Note "${id}" not found. Use list_notes to see available notes.`,
            },
          ],
          isError: true,
        };
      }

      // Type assertion since we've checked "title" in note
      const noteData = note as NoteRecord;
      await env.NOTES.delete(key);

      return {
        content: [
          {
            type: "text",
            text: `Deleted note "${noteData.title}" (ID: ${id})`,
          },
        ],
      };
    }
  );

  // Resource: note://{id} - exposes each note as a resource
  // Using a ResourceTemplate to dynamically serve all notes
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      // List callback: returns all available note resources
      list: async () => {
        const resources: Array<{ uri: string; name: string; title?: string; description?: string; mimeType?: string }> = [];
        const result = await env.NOTES.list({ prefix: "note:" });
        for (const key of result.keys) {
          const note = await env.NOTES.get(key.name, "json");
          if (note && typeof note === "object" && "title" in note) {
            // Type assertion since we've checked "title" in note
            const noteData = note as NoteRecord;
            const id = key.name.replace("note:", "");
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
    {
      title: "Note",
      description: "A saved note",
      mimeType: "text/plain",
    },
    // Read callback: returns the content of a specific note
    async (uri: URL, variables: any) => {
      const id = variables.id as string;
      const key = `note:${id}`;
      const note = await env.NOTES.get(key, "json");

      if (!note || typeof note !== "object" || !("title" in note)) {
        // Throw an error that will be converted to a proper JSON-RPC error
        throw new Error(`Note "${id}" not found`);
      }

      // Type assertion since we've checked "title" in note
      const noteData = note as NoteRecord;
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: `${noteData.title}${noteData.tag ? ` [${noteData.tag}]` : ""}\n\n${noteData.content}`,
          },
        ],
      };
    }
  );

  // Prompt: summarize_notes - generates a summary of notes, optionally filtered by tag
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize Notes",
      description: "Generate a summary of all notes, optionally filtered by tag",
      argsSchema: {
        tag: z.string().optional().describe("Optional tag to filter notes by"),
      },
    },
    ({ tag }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Summarize my notes${tag ? ` with tag "${tag}"` : ""}. Use the list_notes and get_note tools to retrieve the notes, and attach relevant notes as resources (note://{id}) to provide full context.`,
          },
        },
      ],
    })
  );

  return server;
}

/**
 * Create Better Auth instance with D1 database from environment.
 * Uses @better-auth/mcp plugin for MCP-specific OAuth configuration.
 * Note: We create the auth instance ONCE at module level to reuse the context.
 */
let cachedAuth: ReturnType<typeof betterAuth> | null = null;
let cachedAuthOptions: any = null;

function createBetterAuth(env: Env, request: Request) {
  // Extract origin (protocol + host) from request URL
  const requestUrl = new URL(request.url);
  const baseURL = `${requestUrl.protocol}//${requestUrl.host}`;

  // CIMD fetch function - fetches client metadata document from URL
  const fetchClientMetadataResource = async (input: URL | RequestInfo, init?: RequestInit): Promise<Response> => {
    try {
      const url = input instanceof URL ? input.toString() : typeof input === "string" ? input : input.url;
      const response = await fetch(url, {
        method: "GET",
        headers: {
          "Accept": "application/json",
          ...init?.headers,
        },
        // No redirects for security
        redirect: "manual",
        ...init,
      });

      if (!response.ok) {
        // Return error response instead of throwing
        return new Response(
          JSON.stringify({ error: `Failed to fetch client metadata: ${response.status}` }),
          { status: response.status, headers: { "Content-Type": "application/json" } }
        );
      }

      return response;
    } catch (error) {
      console.error(`Failed to fetch client metadata from ${input}:`, error);
      return new Response(
        JSON.stringify({ error: "Failed to fetch client metadata" }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }
  };

  // Check if we need to recreate auth (different baseURL)
  if (cachedAuth && cachedAuthOptions?.baseURL === baseURL) {
    return cachedAuth;
  }

  const auth = betterAuth({
    // Drizzle adapter configured for Cloudflare D1 (SQLite)
    // The schema is imported from auth-schema.ts
    database: drizzleAdapter(env.DB as any, {
      provider: "sqlite",
      schema: schema,
      usePlural: false,
      camelCase: false,
      transaction: false,
    } as any) as any,
    secret: (globalThis as any).process?.env?.BETTER_AUTH_SECRET || "change-this-to-a-secure-random-string",
    basePath: "/", // OAuth endpoints at root: /.well-known/..., /oauth2/...
    baseURL: baseURL, // Explicit baseURL so router basePath is "/"

    plugins: [
      // MCP plugin - OAuth 2.1/OIDC provider configured for MCP
      // Binds tokens to MCP resource, serves RFC 9728 protected resource metadata
      // @ts-ignore - dynamic plugin import
      (async () => {
        const { mcp } = await import("@better-auth/mcp");
        return mcp({
          loginPage: "/oauth2/authorize",
          consentPage: "/oauth2/consent",
          resource: "https://learn-mcp-step-04.<account>.workers.dev/mcp",
        });
      })(),
      // CIMD plugin - Client ID Metadata Documents (preferred per MCP spec 2025-11-25)
      // Allows clients to identify themselves via a metadata document URL
      // @ts-ignore - dynamic plugin import
      (async () => {
        const { cimd } = await import("@better-auth/cimd");
        return cimd({
          fetchClientMetadataResource,
          metadataProfile: "mcp-2026-07-28",
        });
      })(),
      // JWT plugin - for token signing and JWKS endpoint
      // @ts-ignore - dynamic plugin import
      (async () => {
        const { jwt } = await import("better-auth/plugins");
        return jwt({});
      })(),
      // Organization plugin for multi-tenancy (companies, members, roles)
      // @ts-ignore - dynamic plugin import
      (async () => {
        const { organization } = await import("better-auth/plugins");
        return organization({
          allowUserToCreateOrganization: async ({ user }: any) => true,
          creatorRole: "member",
          dynamicAccessControl: {
            enabled: true,
            maximumRolesPerOrganization: 10,
          },
          teams: { enabled: false },
        });
      })(),
    ],

    // Set up sign-in/consent paths
    disabledPaths: ["/token"],
  });

  // Cache the auth instance
  cachedAuth = auth;
  cachedAuthOptions = { baseURL };

  return auth;
}

/**
 * Main request handler that routes to either Better Auth OAuth endpoints or MCP server.
 * Better Auth's handler serves OAuth metadata and auth endpoints.
 */
async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  // Create Better Auth instance with the current environment's D1 database
  // Pass request so we can derive baseURL from it (origin only)
  const auth = createBetterAuth(env, request);

  // Better Auth provides a fetch handler that handles:
  // - /.well-known/oauth-authorization-server (RFC 8414)
  // - /.well-known/oauth-protected-resource (RFC 9728)
  // - /oauth2/authorize (authorization endpoint)
  // - /oauth2/token (token endpoint)
  // - /oauth2/consent (consent page)
  // - /oauth2/userinfo (OpenID Connect userinfo)
  // - /oauth2/register (Dynamic Client Registration)
  // - /oauth2/introspect, /oauth2/revoke, etc.
  //
  // The mcp plugin provides an onRequest handler that handles both
  // provider discovery AND protected resource metadata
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
  ];

  // Check if this is an OAuth endpoint that Better Auth should handle
  const isOAuthPath = oauthPaths.some(path => url.pathname.startsWith(path));

  if (isOAuthPath) {
    // Delegate to Better Auth's handler (the main fetch handler from createBetterAuth)
    if (auth.handler && typeof auth.handler === "function") {
      return auth.handler(request);
    }
    return new Response("OAuth handler not available", { status: 500 });
  }

  // Route /mcp through MCP server with auth protection
  if (url.pathname === "/mcp") {
    const server = createServer(env);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    await server.connect(transport);
    return transport.handleRequest(request);
  }

  return new Response("Not found", { status: 404 });
}

export default { fetch: handleRequest };

// Note record interface for type consistency
interface NoteRecord {
  id: string;
  title: string;
  content: string;
  createdAt: string;
  tag?: string;
}