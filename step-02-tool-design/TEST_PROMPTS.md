# Test Prompts for Claude and ChatGPT

Use these prompts to verify the model correctly selects the right notes tool.

## 1. List all notes
> "Show me all my notes"

**Expected tool:** `list_notes`
**Why:** User wants to see what notes exist — no specific note mentioned.

---

## 2. Create a new note
> "Create a note titled 'Meeting with Ali' with content 'Called Ali at Karachi Foods, wants a price list by Friday'"

**Expected tool:** `create_note`
**Why:** User explicitly asks to create a note with title and content.

---

## 3. Read a specific note (after creating one)
> "Show me the note with ID '1704067200000-abc123'"

**Expected tool:** `get_note`
**Why:** User asks for a specific note by ID.

---

## 4. Delete a note
> "Delete the note with ID '1704067200000-abc123'"

**Expected tool:** `delete_note`
**Why:** User explicitly asks to delete a specific note.

---

## 5. Multi-step workflow (tests tool chaining)
> "List my notes, then show me the full content of the first one"

**Expected tools:** `list_notes` → `get_note`
**Why:** Tests that the model can chain tools — first list to get IDs, then get_note with the ID.

---

## Notes on Testing

- **In Claude:** Add the server as a custom connector at Settings → Connectors, then use these prompts in chat.
- **In ChatGPT:** Add as a custom MCP server in ChatGPT Plugins (Developer Mode), then use `@your-server` prefix or select from the tool menu.
- **In MCP Inspector:** Run `npm run dev` and open the Inspector at the local URL to test tools directly.

## Expected Behavior

| Prompt | Tool Called | Annotation Effect |
|--------|-------------|-------------------|
| "Show me all my notes" | `list_notes` | No confirmation (readOnlyHint: true) |
| "Create a note..." | `create_note` | No confirmation (not destructive) |
| "Show me note ID..." | `get_note` | No confirmation (readOnlyHint: true) |
| "Delete note ID..." | `delete_note` | **Confirmation dialog** (destructiveHint: true) |

## Verifying Structured Output

In the MCP Inspector or by checking the raw response:
- Each tool returns both `content` (text for humans) and `structuredContent` (typed data for models/UI)
- Error responses include `isError: true` with helpful messages