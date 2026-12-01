import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

/**
 * BADLY DESIGNED TOOL EXAMPLES
 *
 * This file demonstrates deliberately poorly designed tools to show what NOT to do.
 * Compare with the well-designed versions in index.ts.
 */

// ❌ BAD: Vague name - doesn't tell the model what it does
// ❌ BAD: No description - model can't understand when to use it
// ❌ BAD: Loose schema - accepts any input, no validation
// ❌ BAD: No annotations - host can't make safe permission choices
// ❌ BAD: No structured output - model and UI can't parse results
// ❌ BAD: Throws opaque errors instead of returning recoverable ones
function registerBadTools(server: McpServer, env: { NOTES: KVNamespace }) {
  // BAD VERSION of create_note
  server.tool(
    "note",  // Vague name - could mean create, read, update, delete
    "",      // Empty description - model has no guidance
    {
      data: z.any(),  // Accepts anything - no validation, no hints
    },
    async ({ data }) => {
      // No input validation - will fail mysteriously at runtime
      const note = data as { title?: string; content?: string };

      if (!note.title || !note.content) {
        throw new Error("Invalid input");  // Opaque error - model can't recover
      }

      const id = `${Date.now()}`;
      await env.NOTES.put(`note:${id}`, JSON.stringify(note));

      // Returns only unstructured text - hard for model/UI to parse
      return {
        content: [{ type: "text", text: "Done" }],  // Useless response
      };
    }
  );

  // BAD VERSION of list_notes
  server.tool(
    "get",  // Ambiguous - get what? One note? All notes?
    "Gets stuff",  // Useless description
    {
      filter: z.string().optional(),  // Vague parameter name
    },
    async ({ filter }) => {
      // No structured output, inconsistent error handling
      const notes = [];
      for await (const key of (env.NOTES.list({ prefix: "note:" })).keys()) {
        notes.push(await env.NOTES.get(key.name));
      }

      if (notes.length === 0) {
        throw new Error("Nothing found");  // Throws instead of returning clear error
      }

      return {
        content: [{ type: "text", text: JSON.stringify(notes) }],  // Raw JSON as text
      };
    }
  );
}

export { registerBadTools };