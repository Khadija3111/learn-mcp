import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";

/**
 * Type for the Cloudflare environment with Workers KV binding.
 */
interface Env {
  NOTES: KVNamespace;
}

/**
 * Factory function that creates a fresh McpServer instance for each request.
 * This ensures the server is completely stateless - no request data is kept in module scope.
 * A fresh server and transport are created for every incoming request.
 */
function createServer(env: Env) {
  const server = new McpServer({
    name: "learn-mcp-step-02",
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
      const notes: Array<{ id: string; title: string }> = [];
      const result = await env.NOTES.list({ prefix: "note:" });
      for (const key of result.keys) {
        const note = await env.NOTES.get(key.name, "json");
        if (note && typeof note === "object" && "title" in note) {
          notes.push({ id: key.name.replace("note:", ""), title: note.title as string });
        }
      }

      // Return structured content alongside text summary
      return {
        content: [
          {
            type: "text",
            text: notes.length === 0
              ? "No notes found. Use create_note to add one."
              : `Found ${notes.length} note(s):\n` + notes.map(n => `- ${n.id}: ${n.title}`).join("\n"),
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

      return {
        content: [
          {
            type: "text",
            text: `Note: ${note.title}\n\n${note.content}`,
          },
        ],
        structuredContent: note,
      };
    }
  );

  // Tool 3: create_note - creates a new note
  server.tool(
    "create_note",
    "Create a new note with a title and content. Returns the new note's ID.",
    {
      title: z.string().min(1).max(200).describe("Title of the note (max 200 characters)"),
      content: z.string().min(1).max(10000).describe("Content of the note (max 10,000 characters)"),
    },
    {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: "Create Note",
    },
    async ({ title, content }) => {
      // Generate a simple ID from timestamp and random suffix
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const key = `note:${id}`;

      const note = {
        id,
        title,
        content,
        createdAt: new Date().toISOString(),
      };

      await env.NOTES.put(key, JSON.stringify(note));

      return {
        content: [
          {
            type: "text",
            text: `Created note "${title}" with ID: ${id}`,
          },
        ],
        structuredContent: { id, title, content, createdAt: note.createdAt },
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

      await env.NOTES.delete(key);

      return {
        content: [
          {
            type: "text",
            text: `Deleted note "${note.title}" (ID: ${id})`,
          },
        ],
        structuredContent: { id, deleted: true },
      };
    }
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