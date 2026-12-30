import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const indexSource = readFileSync(path.join(root, "src", "index.ts"), "utf8");
const tasksSource = readFileSync(path.join(root, "src", "tasks.ts"), "utf8");
const widgetLinkSource = `${indexSource}\n${tasksSource}`;

function matchAll(source: string, re: RegExp): string[] {
  return [...source.matchAll(re)].map((m) => m[1]);
}

describe("MCP Apps widget wiring", () => {
  const toolUris = matchAll(widgetLinkSource, /_meta:\s*\{\s*ui:\s*\{\s*resourceUri:\s*"([^"]+)"/g);
  const resourceUris = matchAll(indexSource, /registerAppResource\(server,\s*"[^"]+",\s*"([^"]+)"/g);

  it("links exactly the four widget tools to their resources", () => {
    expect(new Set(toolUris)).toEqual(
      new Set([
        "ui://orders-table.html",
        "ui://sales-chart.html",
        "ui://order-form.html",
        "ui://task-status.html",
      ])
    );
    expect(toolUris.length).toBe(4);
  });

  it("registers exactly one resource for every tool resourceUri", () => {
    expect(resourceUris.length).toBe(4);
    expect(new Set(resourceUris)).toEqual(new Set(toolUris));
  });

  it("keeps create_order a plain tool with no widget link", () => {
    const createOrder = indexSource.slice(indexSource.indexOf('server.registerTool("create_order"'));
    const block = createOrder.slice(0, createOrder.indexOf("});"));
    expect(block).not.toContain("resourceUri");
  });

  it("serves each widget as self-contained, non-empty HTML", () => {
    const dir = path.join(root, "dist", "widgets");
    const files = readdirSync(dir).filter((f) => f.endsWith(".html"));
    expect(files.length).toBe(4);

    for (const file of files) {
      const html = readFileSync(path.join(dir, file), "utf8");
      expect(html.length).toBeGreaterThan(500);
      expect(html).toContain("<!DOCTYPE html>");
      // No external script/link or relative module import: the host loads one HTML string.
      expect(html).not.toMatch(/<(?:script|link)\b[^>]*\b(?:src|href)="(?!data:)[^"]+"/i);
      expect(html).not.toMatch(/(?:import|from)\s*["']\.\.?\/[^"']+["']/);
      // Uses the ext-apps App bridge to receive the tool result.
      expect(html).toContain("ontoolresult");
      expect(html).toContain("callServerTool");
    }
  });
});
