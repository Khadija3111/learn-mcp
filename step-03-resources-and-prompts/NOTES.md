# Step 03: Resources and Prompts - Notes

**Live MCP URL:** https://learn-mcp-step-03.colearnmcp2026.workers.dev/mcp

## Three MCP Primitives and Feature Classification

### Tools (Model-controlled)
The model (Claude) decides when to invoke tools based on the conversation context.

| Feature | Classification | Rationale |
|---------|---------------|-----------|
| `list_notes` | Tool | Parameterless query the model invokes to discover available notes |
| `get_note` | Tool | Parameterized fetch (by ID) the model invokes when it needs full content |
| `create_note` | Tool | Write operation with side effects; model decides when to create |
| `delete_note` | Tool | Destructive write operation; model decides when to delete |

### Resources (App/User-controlled)
The host application or user chooses which resources to attach to the conversation context. Resources are read-only data at fixed URIs.

| Feature | Classification | Rationale |
|---------|---------------|-----------|
| `note://{id}` | Resource | Reference data (note content) that users want to explicitly attach; browsable via resource list; read-only, no side effects |

### Prompts (User-controlled)
The user explicitly selects prompts from a menu (slash commands). They are parameterized message templates.

| Feature | Classification | Rationale |
|---------|---------------|-----------|
| `summarize_notes` | Prompt | Reusable workflow the user initiates on demand; takes optional `tag` argument; returns messages instructing the model to use tools/resources |

## Why MCP Prompts Are Rarely Used Today

MCP prompts were designed for reusable, user-initiated workflows (slash commands). However, they have seen limited adoption because:

1. **Client support is inconsistent** — Not all MCP clients surface prompts in their UI (some only show tools)
2. **No dynamic loading** — Prompts are static templates registered at server start; they can't adapt to context
3. **Model doesn't choose them** — The user must manually invoke them; the model can't proactively suggest a prompt
4. **Limited composability** — Prompts return fixed message arrays; they can't chain or conditionally include other prompts

## How Skills Over MCP (Step 10) Differ from Prompts

| Aspect | MCP Prompts | Skills over MCP |
|--------|-------------|-----------------|
| **Who chooses** | User (explicitly via slash command/menu) | Model (automatically loads when relevant) |
| **When they load** | Only when user manually invokes | Dynamically when model detects relevance via skill metadata |
| **Cross-client support** | Inconsistent; many clients don't show prompts | Better; skills are discovered via `skills/list` and loaded via `resources/read` on `skill://` URIs |
| **Composition** | Fixed message templates | Modular, composable units with their own tools/resources |
| **Updates** | Server restart needed to change | Can be versioned and updated independently |

Skills are the modern successor to prompts because they integrate with the model's tool-selection logic: the model sees available skills, decides which are relevant, and loads them automatically — no user action required.

## Client Support Notes

**ChatGPT custom MCP connector:** ChatGPT's UI lists and invokes **tools only** — `get_note`, `list_notes`, `create_note`, `delete_note`. It does not surface `note://{id}` resources or the `summarize_notes` prompt in its interface. I verified resources and prompts work correctly via the MCP Inspector (showing 8 resource URIs and the `summarize_notes` prompt), so the server exposes them properly; ChatGPT's client simply doesn't surface resources or prompts yet.

## Reflection

### What I Learned
- The three MCP primitives serve distinct control models: model-controlled (tools), app/user-controlled (resources), user-controlled (prompts)
- Resource templates with `list` callbacks enable dynamic resource enumeration from KV storage
- Prompts are simple message templates but have limited real-world adoption
- Skills over MCP address prompts' limitations by making procedures model-discoverable and composable

### What Was Hard and How I Overcame It
- **Stateless HTTP + list-changed notifications**: In a stateless server (fresh instance per request), `sendResourceListChanged()` only notifies the current request's transport. This is a fundamental limitation of stateless designs. I documented this clearly and accepted it as expected for this step.
- **ResourceTemplate list callback**: The SDK expects a specific return type (`ListResourcesResult`). I had to match the exact shape: `{ resources: [...] }` with proper resource metadata.
- **Prompt argument types**: MCP prompts only accept string arguments. I used `z.string().optional()` for the tag filter.

### What I Will Learn Next Independently
- How to implement proper resource subscriptions with WebSocket/long-polling for real-time notifications
- Skill development in Step 10: creating `skill://` resources that the model can dynamically load
- Testing resource/prompt visibility across different MCP clients (Claude Desktop, claude.ai, ChatGPT, MCP Inspector)