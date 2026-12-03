import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import type { Variables } from "@modelcontextprotocol/sdk/shared/uriTemplate.js";

// Cloudflare Workers types
interface KVNamespace {
  get(key: string, type?: "text" | "json" | "arrayBuffer" | "stream"): Promise<string | object | ArrayBuffer | ReadableStream | null>;
  put(key: string, value: string | ArrayBuffer | ReadableStream, options?: { expiration?: number; expirationTtl?: number; metadata?: unknown }): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<{ keys: Array<{ name: string; expiration?: number; metadata?: unknown }>; list_complete: boolean; cursor?: string }>;
}

/**
 * Type for the Cloudflare environment with Workers KV binding.
 */
interface Env {
  NOTES: KVNamespace;
}

/**
 * Note schema with optional tag field.
 */
const NoteSchema = z.object({
  id: z.string(),
  title: z.string(),
  content: z.string(),
  createdAt: z.string(),
  tag: z.string().optional(),
});

type Note = z.infer<typeof NoteSchema>;

/**
 * Factory function that creates a fresh McpServer instance for each request.
 * This ensures the server is completely stateless - no request data is kept in module scope.
 * A fresh server and transport are created for every incoming request.
 */
function createServer(env: Env) {
  const server = new McpServer({
    name: "learn-mcp-step-03",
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
      const notes: Array<{ id: string; title: string; tag?: string }> = [];
      const result = await env.NOTES.list({ prefix: "note:" });
      for (const key of result.keys) {
        const note = await env.NOTES.get(key.name, "json");
        if (note && typeof note === "object" && "title" in note) {
          const noteData = note as Note;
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

      const noteData = note as Note;
      return {
        content: [
          {
            type: "text",
            text: `Note: ${noteData.title}${noteData.tag ? ` [${noteData.tag}]` : ""}\n\n${noteData.content}`,
          },
        ],
        structuredContent: noteData,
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

      const note: Note = {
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

      const noteData = note as Note;
      await env.NOTES.delete(key);

      // Notify clients that the resource list has changed
      server.sendResourceListChanged();

      return {
        content: [
          {
            type: "text",
            text: `Deleted note "${noteData.title}" (ID: ${id})`,
          },
        ],
        structuredContent: { id, deleted: true },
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
            const noteData = note as Note;
            const id = key.name.replace("note:", "");
            resources.push({
              uri: `note://${id}`,
              name: noteData.title,
              title: noteData.title,
              description: noteData.content.slice(0, 100) + (noteData.content.length > 100 ? "..." : ""),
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
    async (uri: URL, variables: Variables) => {
      const id = variables.id as string;
      const key = `note:${id}`;
      const note = await env.NOTES.get(key, "json");

      if (!note || typeof note !== "object" || !("title" in note)) {
        // Throw an error that will be converted to a proper JSON-RPC error
        throw new Error(`Note "${id}" not found`);
      }

      const noteData = note as Note;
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
 * Stateless Streamable HTTP handler: each request gets a fresh server and transport.
 * The env parameter is provided by Cloudflare Workers and contains the KV binding.
 */
async function handleMcpRequest(request: Request, env: Env): Promise<Response> {
  const server = createServer(env);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });

  await server.connect(transport);
  return transport.handleRequest(request);
}

export default { fetch: handleMcpRequest };