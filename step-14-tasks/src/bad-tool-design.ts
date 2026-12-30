import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * BADLY DESIGNED TOOL EXAMPLES
 *
 * This file demonstrates deliberately poorly designed tools to show what NOT to do.
 * Compare with the well-designed versions in index.ts.
 *
 * NOTE: This step no longer uses a KV namespace for notes — sales data lives in Neon Postgres instead.
 * The `registerBadTools` function is kept for illustration but its tool signatures have been updated
 * to not depend on the KV binding. The "bad" examples still show what NOT to do, just without the NOTES env var.
 */

// ❌ BAD: Vague name - doesn't tell the model what it does
// ❌ BAD: No description - model can't understand when to use it
// ❌ BAD: Loose schema - accepts any input, no validation
// ❌ BAD: No annotations - host can't make safe permission choices
// ❌ BAD: No structured output - model and UI can't parse results
function registerBadTools(server: McpServer) {
  // BAD VERSION of create_note — no longer uses env.NOTES (KV removed from step 05)
  server.registerTool(
    "note",  // Vague name - could mean create, read, update, delete
    {
      description: "",      // Empty description - model has no guidance
      inputSchema: z.object({
        data: z.any(),  // Accepts anything - no validation, no hints
      }),
    },
    async ({ data }) => {
      // No input validation - will fail mysteriously at runtime
      const note = data as { title?: string; content?: string };

      if (!note.title || !note.content) {
        throw new Error("Invalid input");  // Opaque error - model can't recover
      }

      // KV binding removed from this step — notes now stored in Neon Postgres
      // This tool would need a DB binding to persist notes

      // Returns only unstructured text - hard for model/UI to parse
      return {
        content: [{ type: "text", text: "Done" }],  // Useless response
      };
    }
  );

  // BAD VERSION of list_notes — no longer queries env.NOTES
  server.registerTool(
    "get",  // Ambiguous - get what? One note? All notes?
    {
      description: "Gets stuff",  // Useless description
      inputSchema: z.object({
        filter: z.string().optional(),  // Vague parameter name
      }),
    },
    async ({ filter }) => {
      // No structured output, inconsistent error handling
      // KV binding removed — would need DB access to list notes
      const notes = [];

      // no-op: no NOTES binding in this step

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