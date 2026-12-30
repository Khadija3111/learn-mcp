import { defineConfig } from "vitest/config";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// Kept separate from vite.config.ts, which builds one widget per run and
// therefore requires WIDGET_ENTRY to be set.
export default defineConfig({
  resolve: {
    alias: {
      // Vitest runs in Node; stand in for the Workers-only virtual module.
      "cloudflare:workers": fileURLToPath(new URL("./tests/stubs/cloudflare-workers.ts", import.meta.url)),
    },
  },
  plugins: [
    {
      // Load .md and .html files as plain text modules, the same way Wrangler's
      // Text rules do for the Worker, so tests can import src/index.ts directly.
      name: "text-modules",
      enforce: "pre",
      async load(id) {
        const file = id.split("?")[0];
        if (file.endsWith(".md") || file.endsWith(".html")) {
          const text = await readFile(file, "utf8");
          return `export default ${JSON.stringify(text)};`;
        }
      },
    },
  ],
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
  },
});
