import { defineConfig } from "vitest/config";

// Kept separate from vite.config.ts, which builds one widget per run and
// therefore requires WIDGET_ENTRY to be set.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
  },
});
