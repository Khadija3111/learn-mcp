import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import * as sf from "vite-plugin-singlefile";
import path from "node:path";

// vite-plugin-singlefile v2.x uses named export viteSingleFile
const singleFile = sf.viteSingleFile || sf.default || sf;

// Each widget is built in its own Vite run so Rollup cannot split React or
// other shared modules into a separate chunk. MCP Apps serve one HTML string
// per ui:// resource, so any external script or import would 404 inside the
// host sandbox and the widget would never render.
const WIDGETS: Record<string, string> = {
  "orders-table": "widgets/orders-table-entry.html",
  "sales-chart": "widgets/sales-chart-entry.html",
  "order-form": "widgets/order-form-entry.html",
  "task-status": "widgets/task-status-entry.html",
};

const widget = process.env.WIDGET_ENTRY ?? "";
const input = WIDGETS[widget];
if (!input) {
  throw new Error(`WIDGET_ENTRY must be one of: ${Object.keys(WIDGETS).join(", ")}`);
}

export default defineConfig({
  root: "widgets",
  build: {
    outDir: "../dist/widgets",
    // build-widgets.js cleans dist/widgets once, then builds each widget in turn.
    emptyOutDir: false,
    rollupOptions: {
      input: path.resolve(process.cwd(), input),
    },
  },
  plugins: [react(), singleFile({ useRecommendedBuildConfig: true })],
});
