/**
 * Print every tool registered on the step-12 MCP server: name and description.
 * Uses Vite's SSR loader so the TypeScript sources and .md/.html text modules
 * load the same way they do in tests, without starting a Worker or touching
 * D1, KV, AI or Postgres.
 */
import { createServer as createViteServer } from "vite";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const vite = await createViteServer({
  configFile: false,
  root: process.cwd(),
  appType: "custom",
  logLevel: "error",
  server: { middlewareMode: true },
  resolve: {
    alias: {
      // Node has no Workers virtual module; the stub lets the DO class load here.
      "cloudflare:workers": fileURLToPath(new URL("../tests/stubs/cloudflare-workers.ts", import.meta.url)),
    },
  },
  plugins: [
    {
      name: "print-tools-text-modules",
      enforce: "pre",
      async load(id) {
        const file = id.split("?")[0];
        if (file.endsWith(".md") || file.endsWith(".html")) {
          const text = await readFile(file, "utf8").catch((err) => {
            if (file.endsWith(".md")) throw err;
            // Widget HTML is not needed to list tools; allow a clean tree before build:widgets.
            return "";
          });
          return `export default ${JSON.stringify(text)};`;
        }
      },
    },
  ],
});

let server;
let client;

try {
  const { createServer } = await vite.ssrLoadModule("/src/index.ts");
  const { TenantRouter } = await vite.ssrLoadModule("/src/tenant-router.ts");

  // Dummy bindings: createServer only registers tools and resources here.
  const env = {
    DB: {},
    HYPERDRIVE: { connectionString: "postgres://placeholder/placeholder" },
    HYPERDRIVE_ENTERPRISE: { connectionString: "postgres://placeholder/placeholder" },
    SETTINGS: { get: async () => null, put: async () => undefined },
    AI: {},
  };
  const auth = { userId: "print-tools", orgId: "print-tools", role: "admin", tier: "shared" };
  const playbookStore = {
    async load() {
      return null;
    },
    async save() {
      throw new Error("print:tools does not save playbooks");
    },
  };

  server = await createServer(env, auth, new TenantRouter(env), "https://example.test", { playbookStore });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "print-tools", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const { tools } = await client.listTools();
  for (const tool of tools) {
    console.log(`${tool.name}: ${tool.description ?? ""}`);
  }
} finally {
  if (client) await client.close();
  if (server) await server.close();
  await vite.close();
}
