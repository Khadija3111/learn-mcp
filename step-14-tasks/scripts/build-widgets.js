// Build script: bundle each React widget into a self-contained HTML file using Vite.
// Usage: node ./scripts/build-widgets.js
// Output: dist/widgets/*.html (one HTML file per widget, no external assets)

import { build } from "vite";
import { readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";

const WIDGETS = ["orders-table", "sales-chart", "order-form", "task-status"];
const outDir = path.resolve("dist/widgets");

// Start clean so a stale HTML or chunk from an earlier build cannot linger.
rmSync(outDir, { recursive: true, force: true });

try {
  for (const name of WIDGETS) {
    process.env.WIDGET_ENTRY = name;
    await build({ configFile: path.resolve("vite.config.ts"), logLevel: "warn" });
  }
} catch (e) {
  console.error("Widget build failed:", e?.message ?? e);
  process.exit(1);
}

// Verify every widget is a single self-contained HTML file: the host serves it
// as one resource, so any <script src>, <link href> or relative import breaks.
const files = readdirSync(outDir);
for (const file of files) {
  if (!file.endsWith(".html")) {
    console.error(`Widget build produced unexpected output: ${file}`);
    process.exit(1);
  }
  const full = path.join(outDir, file);
  const html = readFileSync(full, "utf8");
  const externalRefs = [...html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="(?!data:)([^"]+)"/gi)].map((m) => m[1]);
  const relativeImports = [...html.matchAll(/(?:import|from)\s*["']\.\.?\/[^"']+["']/g)].map((m) => m[0]);
  if (externalRefs.length || relativeImports.length) {
    console.error(`${file} is not self-contained: ${[...externalRefs, ...relativeImports].join(", ")}`);
    process.exit(1);
  }
  if (html.length < 500) {
    console.error(`${file} is unexpectedly small (${html.length} chars)`);
    process.exit(1);
  }
  console.log(`  ${file}: ${statSync(full).size} bytes`);
}

if (files.length !== WIDGETS.length) {
  console.error(`Expected ${WIDGETS.length} widget HTML files, found ${files.length}`);
  process.exit(1);
}

console.log("Widget build complete.");
