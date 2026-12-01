Live MCP URL: https://learn-mcp-step-02.colearnmcp2026.workers.dev/mcp

# Step 02: Designing Good Tools - Implementation Notes

## What I Built

I rebuilt the minimal step 01 server into a four-tool notes system stored in Cloudflare Workers KV. The tools are: `list_notes`, `get_note`, `create_note`, and `delete_note`.

## Key Design Decisions

### 1. Tool Names and Descriptions
- **Names are prompts**: Instead of the vague "note" from step 01, I used specific tool names (`create_note`, `get_note`, `list_notes`, `delete_note`) that tell the model exactly when to use each one.
- **Descriptions are detailed**: Each tool's description explains its purpose and guidance (e.g., "Create a new note with a title and content. Returns the new note's ID.")

### 2. Input Schemas with Zod
Used strict schemas with limits:
- `title`: string, minimum 1 character, maximum 200 characters
- `content`: string, minimum 1 character, maximum 10,000 characters
- `id`: string, minimum 1, maximum 100 characters

These prevent invalid calls before execution and provide helpful error messages.

### 3. Tool Annotations
Added annotations to inform hosts (Claude, ChatGPT) about tool safety:
- `readOnlyHint: true` on `list Notes` and `get_note` - no confirmation needed
- `destructiveHint: true` on `delete_note` - confirmation dialog required
- `idempotentHint: true` on `delete_note` - safe to retry the same call
- `openWorldHint: false` on all tools - closed system (doesn't search the web)

### 4. Structured Output
Each tool returns both:
- **`content`**: Human-readable text (for users)
- **`structuredContent`**: Typed JSON (for models and UI widgets)

Example:
```typescript
return {
  content: [{
    type: "text",
    text: `Created note "${title}" with ID: ${id}`
  }],
  structuredContent: { id, title, content, createdAt: note.createdAt }
};
```

### 5. Error Handling
Instead of throwing exceptions, each tool returns recoverable errors:
```typescript
if (!note) {
  return {
    content: [{
      type: "text",
      text: `Note "${id}" not found. Use list_notes to see available notes.`
    }],
    isError: true
  };
}
```

The error message guides the model to self-correct (list notes first, then retry).

### 6. Stateless Server with KV Storage
- The server remains stateless (fresh instance per request)
- Notes go in Workers KV (eventually consistent, up-to-60s propagation)
- Business data will move to Neon with forced row-level security in step 6

### 7. Bad vs Good Design Comparison
Created `BAD_VS_GOOD_DESIGN.md` and `bad-tool-design.ts` showing:
- Bad design: vague names, no descriptions, loose schemas, no annotations, opaque errors
- Good design: clear names, detailed descriptions, tight schemas, annotations, recoverable errors, structured output

The good design gets called correctly more often because names, descriptions, and schemas serve as prompts for the model.

## Files Created/Modified

### Modified
- `src/index.ts` - New notes toolset with Workers KV, annotations, structured output
- `wrangler.jsonc` - Added KV namespace binding
- `package.json` - Renamed to `learn-mcp-step-02`
- `.dev.vars.example` - Added placeholder for KV namespace ID

### Created
- `src/bad-tool-design.ts` - Deliberately poorly designed tools
- `BAD_VS_GOOD_DESIGN.md` - Detailed comparison document
- `TEST_PROMPTS.md` - 5 realistic test prompts for Claude and ChatGPT
- `DEPLOYMENT.md` - Complete deployment guide with KV namespace commands

## How to Deploy (Your Turn)

### Step 1: Create KV Namespace
```bash
cd step-02-tool-design
npx wrangler kv namespace create NOTES
```

You'll see output like:
```
Created namespace with id: xxxxxxxxxxxxxxxxxxxxxxxxxxx
Add the following to your wrangler.jsonc:
kv_namespaces = [
  { binding = "NOTES", id = "xxxxxxxxxxxxxxxxxxxxxxxx" },
  { binding = "NOTES", id = "yyyyyyyyyyyyyyyyyyyyyyyy", preview_id = "xxxxxxxxxxxxxxxxxxxxxxxx" }
]
```

Update `wrangler.jsonc` with the returned ID.

### Step 2: Deploy
```bash
npm run deploy
```

### Step 3: Test
See `TEST_PROMPTS.md` for 5 test prompts to try in Claude and ChatGPT.

## What I Learned

Tool design is more important than anything else in this bootcamp. Well-designed tools mean:
- Fewer wrong calls from the model
- Less wasted tokens
- Safer confirmations (annotations tell hosts which tools change data)
- Better UX (structured output feeds models and UI widgets)
- Easier error recovery (clear, actionable error messages)

The bad design examples help me understand what NOT to do, and the comparison document shows the real-world impact on model behavior.

## Remaining Work

1. **Deploy** to Cloudflare (requires wrangler auth)
2. **Create the KV namespace** (part of deployment)
3. **Test** in Claude and ChatGPT (import deployment in their settings)
4. **Take screenshots** - `claude.png` and `chatgpt.png` showing tools working
5. **Add the live MCP URL** at the top of this NOTES.md file
6. **Tag** the step (`step-02-done`) in GitHub Desktop
7. **Submit** through the form

## Submissions Checklist Status

- ✅ Your fork is synced with the bootcamp repo
- ⏳ All code for this step is in `step-02-tool-design/` and pushed to your fork
- ✅ No secrets are committed (`.dev.vars.example` only)
- ⏳ The server is deployed to your own Cloudflare account and the `/mcp` URL works
- ⏳ It works in claude.ai or Claude Desktop
- ⏳ It works in ChatGPT (custom MCP server)
- ⏳ Screenshots are committed in this step's folder as `claude.png` and `chatgpt.png`
- ⏳ NOTES.md starts with this step's live `/mcp` URL
- ⏳ Tagged `step-02-done` and pushed in GitHub Desktop
- ⏳ Submitted once through the form