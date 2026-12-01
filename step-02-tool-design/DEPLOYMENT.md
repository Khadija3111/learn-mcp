# Deployment Guide for Step 02

## 1. Create Workers KV Namespace

Run these commands to create the KV namespace for notes storage:

```bash
# Create production namespace
wrangler kv namespace create NOTES

# Create preview namespace (for local development)
wrangler kv namespace create NOTES --preview
```

**Output example:**
```
🎉 Created namespace with id: xxxxxxxxxxxxxxxxxxxxxxxx
Add the following to your wrangler.jsonc:
kv_namespaces = [
  { binding = "NOTES", id = "xxxxxxxxxxxxxxxxxxxxxxxx" },
  { binding = "NOTES", id = "yyyyyyyyyyyyyyyyyyyyyyyy", preview_id = "xxxxxxxxxxxxxxxxxxxxxxxx" }
]
```

## 2. Update wrangler.jsonc

Replace the placeholder ID in `wrangler.jsonc` with the actual namespace ID from step 1:

```jsonc
"kv_namespaces": [
  {
    "binding": "NOTES",
    "id": "your-actual-namespace-id-here",
    "preview_id": "your-preview-namespace-id-here"
  }
]
```

## 3. Local Development

```bash
# Start local development server
npm run dev

# In another terminal, test with MCP Inspector
# The Inspector will be available at the URL shown (typically http://localhost:3000/mcp)
```

## 4. Deploy to Cloudflare

```bash
# Deploy to Cloudflare Workers
npm run deploy
```

**Output:** Your server will be available at:
```
https://learn-mcp-step-02.<your-subdomain>.workers.dev/mcp
```

## 5. Connect to Clients

### Claude.ai / Claude Desktop
1. Go to Settings → Connectors
2. Click "Add custom connector"
3. Enter the MCP URL: `https://learn-mcp-step-02.<your-subdomain>.workers.dev/mcp`
4. Save and test with the prompts in `TEST_PROMPTS.md`

### ChatGPT (Custom MCP Server)
1. Go to ChatGPT → Settings → Developer Mode (or "ChatGPT Plugins")
2. Add custom MCP server with the same URL
3. Test with the same prompts

## 6. Verify Deployment

Test these in both clients:
1. "Show me all my notes" → should call `list_notes`
2. "Create a note titled 'Test' with content 'Hello world'" → should call `create_note`
3. "Show me the note with ID [ID from step 2]" → should call `get_note`
4. "Delete the note with ID [ID from step 2]" → should call `delete_note` with confirmation

## Important Notes

- **KV is eventually consistent** — writes may take up to 60 seconds to propagate globally. This is fine for notes.
- **No auth yet** — this step uses a shared KV namespace. Step 4 adds Better Auth with per-company isolation.
- **Worker name** — deployed as `learn-mcp-step-02` so it doesn't replace step 01.