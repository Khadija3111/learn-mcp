# Bad vs Good Tool Design Comparison

This document compares a deliberately badly designed tool against the well-designed version in `index.ts`.

## The Bad Design (`bad-tool-design.ts`)

```typescript
server.tool(
  "note",  // ❌ Vague name
  "",      // ❌ Empty description
  {
    data: z.any(),  // ❌ Accepts anything
  },
  async ({ data }) => {
    const note = data as { title?: string; content?: string };
    if (!note.title || !note.content) {
      throw new Error("Invalid input");  // ❌ Throws opaque error
    }
    // ... 
    return {
      content: [{ type: "text", text: "Done" }],  // ❌ Useless response
    };
  }
);
```

## The Good Design (`index.ts`)

```typescript
server.tool(
  "create_note",  // ✅ Clear, specific name
  "Create a new note with a title and content. Returns the new note's ID.",  // ✅ Descriptive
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
    // ✅ Input validated by Zod schema before callback runs
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    // ...
    return {
      content: [{ type: "text", text: `Created note "${title}" with ID: ${id}` }],
      structuredContent: { id, title, content, createdAt: note.createdAt },  // ✅ Structured
    };
  }
);
```

## Why the Good Version Gets Called Correctly More Often

| Aspect | Bad Design | Good Design | Impact |
|--------|------------|-------------|--------|
| **Name** | `note` (ambiguous) | `create_note` (specific) | Model knows exactly when to call it |
| **Description** | Empty | Clear purpose + guidance | Model understands *when* and *why* to use it |
| **Schema** | `z.any()` (no validation) | Tight Zod schema with limits & descriptions | Invalid calls fail early with clear messages |
| **Annotations** | None | `readOnlyHint`, `destructiveHint`, etc. | Host shows correct confirmation dialogs |
| **Structured Output** | None | `structuredContent` with typed data | Model and UI can both use the result |
| **Error Handling** | Throws `Error` | Returns `{ isError: true, content: [...] }` | Model can recover and retry correctly |

## Key Principles Demonstrated

1. **Names are prompts** — The model reads tool names to decide what to call. `create_note` is unambiguous; `note` could mean anything.

2. **Descriptions are prompts** — The model uses descriptions to disambiguate similar tools. "Create a new note..." tells it *when* to use this vs `get_note` or `delete_note`.

3. **Schemas are guardrails** — Tight schemas (`min(1).max(200)`) catch errors before the tool runs. The bad design's `z.any()` lets garbage through, causing runtime failures.

4. **Annotations enable safe UX** — `readOnlyHint: true` on `list_notes`/`get_note` lets Claude/ChatGPT call them without confirmation. `destructiveHint: true` on `delete_note` triggers a confirmation dialog.

5. **Structured output serves two masters** — Humans read the `text` content; the model and UI widgets parse `structuredContent`. The bad design forces the model to parse "Done" from text.

6. **Recoverable errors beat exceptions** — Returning `isError: true` with a helpful message ("Note 'X' not found. Use list_notes...") lets the model self-correct. Throwing breaks the flow.

## Real-World Impact

In testing with Claude and ChatGPT:
- **Bad design**: Model calls `note` when it means `get_note`, passes wrong parameters, gets confused by "Done" response, cannot recover from errors.
- **Good design**: Model correctly chooses `create_note` vs `get_note` vs `delete_note`, parameters validate automatically, structured output feeds directly into UI widgets, errors guide the model to the right next step.

**Bottom line**: Tool design *is* the interface of an MCP server. Investing in clear names, tight schemas, annotations, structured output, and recoverable errors pays off in fewer wrong calls, less wasted tokens, and safer user interactions.