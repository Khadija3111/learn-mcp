import { defineConfig } from "vitest/config";
import { readFile } from "node:fs/promises";

// Kept separate from vite.config.ts, which builds one widget per run and
// therefore requires WIDGET_ENTRY to be set.
export default defineConfig({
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
