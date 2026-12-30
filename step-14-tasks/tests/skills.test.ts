import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { Client, SERVER_INFO_META_KEY } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { createServer } from "../src/index";
import { TenantRouter } from "../src/tenant-router";
import { buildSkill } from "../src/skills/registry";
import { registerSkills, SKILLS_EXTENSION } from "../src/skills/serve";
import { connectModern, type ModernConnection } from "./helpers/modern-mcp";
import worker from "../src/index";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const skillDir = path.join(root, "src", "skills", "monthly-sales-review");
const skillFile = path.join(skillDir, "SKILL.md");
const skillText = readFileSync(skillFile, "utf8");
const skillBytes = readFileSync(skillFile);

const SKILL_URI = "skill://monthly-sales-review/SKILL.md";

function nodeSha256(bytes: Buffer): string {
  return "sha256:" + createHash("sha256").update(bytes).digest("hex");
}

// Dummy bindings: these tests never reach D1, KV, AI or Postgres.
// Connection strings are placeholders, not real credentials.
const env = {
  DB: {} as any,
  HYPERDRIVE: { connectionString: "postgres://placeholder/placeholder" },
  HYPERDRIVE_ENTERPRISE: { connectionString: "postgres://placeholder/placeholder" },
  SETTINGS: { get: async () => null, put: async () => undefined } as any,
  AI: {} as any,
};

const auth = { userId: "user-1", orgId: "org-1", role: "admin", tier: "shared" as const };

// Stub playbook store: these tests focus on the shared skill and never reach Postgres.
const playbookStore = {
  async load() {
    return null;
  },
  async save() {
    throw new Error("playbook save is not used in skills.test.ts");
  },
};

// Accept any result shape and keep every field (resultType, ttlMs, cacheScope...).
const AnyResult = z.object({}).passthrough();

// Request metadata a 2026-07-28 client sends in params._meta (spec: every request MUST carry it).
const REQUEST_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "skills-test-client", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

// Exact frontmatter of src/skills/monthly-sales-review/SKILL.md, field by field.
const EXPECTED_FRONTMATTER = {
  name: "monthly-sales-review",
  description:
    "Prepare a company's monthly sales review. Use when the user asks for a monthly sales review, a sales recap or a month-end summary. Calls get_sales_summary then list_orders (paging with cursor), relies on the sales-chart and orders-table widgets, and writes a short narrative with three recommendations.",
  license: "MIT",
  metadata: { version: "1.2.0", owner: "stockroom" },
};

describe("monthly-sales-review registry", () => {
  it("builds an entry whose digest and size match the SKILL.md bytes", async () => {
    const skill = await buildSkill("monthly-sales-review", skillText);
    expect(skill.entry.uri).toBe(SKILL_URI);
    expect(skill.entry.frontmatter.name).toBe("monthly-sales-review");
    expect(skill.entry.frontmatter.description).toContain("monthly sales review");
    expect((skill.entry.frontmatter.metadata as Record<string, string>).version).toBe("1.2.0");
    expect(skill.entry.resources).toEqual([
      { uri: SKILL_URI, digest: nodeSha256(skillBytes), size: skillBytes.byteLength },
    ]);
  });

  it("contains no company data: no org ids, customers or amounts", () => {
    expect(skillText).not.toMatch(/org-1|orgId\s*[:=]\s*["']\w/);
    expect(skillText).not.toMatch(/\$\d/);
  });

  it("uses only the real company-scoped tools and step-9 widgets", () => {
    for (const name of ["get_sales_summary", "list_orders", "find_products"]) {
      expect(skillText).toContain(name);
    }
    expect(skillText).toContain("ui://sales-chart.html");
    expect(skillText).toContain("ui://orders-table.html");
    expect(skillText.toLowerCase()).toContain("nextcursor");
  });

  it("keeps only sales-review guidance, not guidance for unrelated tools", () => {
    expect(skillText).not.toContain("## Tool guidance");
    for (const name of [
      "list_company_members",
      "describe_schema",
      "answer_business_question",
      "compare_designs",
      "list_my_companies",
      "get_company_settings",
      "update_company_settings",
      "invite_member",
      "remove_member",
      "search_sales_policy",
      "add_policy_document",
      "get_sales_review_guide",
      "get_company_playbook",
      "update_company_playbook",
    ]) {
      expect(skillText).not.toContain(name);
    }
  });
});

describe("skills over MCP wire methods", () => {
  let server: Awaited<ReturnType<typeof createServer>>;
  let connection: ModernConnection;
  let client: Client;

  beforeAll(async () => {
    server = await createServer(env, auth, new TenantRouter(env), "https://example.test", { playbookStore });
    connection = await connectModern(
      () => createServer(env, auth, new TenantRouter(env), "https://example.test", { playbookStore }),
      {
        name: "skills-test",
        version: "1.0.0",
        acceptResultTypes: [
          ["skills/list", "complete"],
          ["skills/get", "complete"],
          ["resources/read", "complete"],
          ["resources/list", "complete"],
          ["server/discover", "complete"],
        ],
      }
    );
    client = connection.client;
  });

  afterAll(async () => {
    await connection.close();
    await server.close();
  });

  it("declares the io.modelcontextprotocol/skills extension with resources capability", () => {
    // Exact identifier from the spec: one slash after "io.modelcontextprotocol".
    expect(SKILLS_EXTENSION).toBe("io.modelcontextprotocol/skills");
    expect(SKILLS_EXTENSION).toMatch(/^io\.modelcontextprotocol\/skills$/);
    const caps = (server.server as any).getCapabilities();
    expect(caps.resources).toBeTruthy();
    expect(Object.keys(caps.extensions)).toEqual([
      "io.modelcontextprotocol/skills",
      "io.modelcontextprotocol/tasks",
    ]);
    expect(caps.extensions).toEqual({
      "io.modelcontextprotocol/skills": {},
      "io.modelcontextprotocol/tasks": {},
    });

    // The negotiated discovery handshake carries the same declarations to the client.
    const clientCaps = client.getServerCapabilities();
    expect(clientCaps?.resources).toBeTruthy();
    expect((clientCaps as any)?.extensions).toEqual({
      "io.modelcontextprotocol/skills": {},
      "io.modelcontextprotocol/tasks": {},
    });
  });

  it("skills/list entry has the spec shape: uri, full frontmatter, sha256 digest, UTF-8 byte size", async () => {
    const result: any = await client.request({ method: "skills/list", params: {} }, AnyResult);
    const skill = result.skills.find((s: any) => s.uri === SKILL_URI);
    expect(Object.keys(skill).sort()).toEqual(["frontmatter", "resources", "uri"]);
    // frontmatter matches SKILL.md field by field, verbatim.
    expect(skill.frontmatter).toEqual(EXPECTED_FRONTMATTER);
    expect(skillText).toContain(`name: ${EXPECTED_FRONTMATTER.name}\n`);
    expect(skillText).toContain(`description: ${EXPECTED_FRONTMATTER.description}\n`);
    expect(skillText).toContain(`license: ${EXPECTED_FRONTMATTER.license}\n`);
    expect(skillText).toContain(`  version: "${EXPECTED_FRONTMATTER.metadata.version}"\n`);
    expect(skillText).toContain(`  owner: ${EXPECTED_FRONTMATTER.metadata.owner}\n`);

    expect(skill.resources).toHaveLength(1);
    expect(Object.keys(skill.resources[0]).sort()).toEqual(["digest", "size", "uri"]);
    expect(skill.resources[0].digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(skill.resources[0].size).toBe(Buffer.byteLength(skillText, "utf8"));
  });

  it("accepts params._meta on skills/list, skills/get, resources/read and resources/list", async () => {
    const list: any = await client.request({ method: "skills/list", params: { _meta: REQUEST_META } }, AnyResult);
    expect(list.resultType).toBe("complete");
    expect(list.skills.some((s: any) => s.uri === SKILL_URI)).toBe(true);

    const get: any = await client.request(
      { method: "skills/get", params: { uri: SKILL_URI, _meta: REQUEST_META } },
      AnyResult
    );
    expect(get.resultType).toBe("complete");
    expect(get.skill.uri).toBe(SKILL_URI);

    const read: any = await client.request(
      { method: "resources/read", params: { uri: SKILL_URI, _meta: REQUEST_META } },
      AnyResult
    );
    expect(read.resultType).toBe("complete");
    expect(read.contents[0].text).toBe(skillText);

    const resources: any = await client.request(
      { method: "resources/list", params: { _meta: REQUEST_META } },
      AnyResult
    );
    expect(resources.resources.some((r: any) => r.uri === SKILL_URI)).toBe(true);
  });

  it("skills/list contains monthly-sales-review and is complete, private, with ttlMs", async () => {
    const result: any = await client.request({ method: "skills/list", params: {} }, AnyResult);
    expect(result.resultType).toBe("complete");
    expect(typeof result.ttlMs).toBe("number");
    expect(result.cacheScope).toBe("private");
    const skill = result.skills.find((s: any) => s.uri === SKILL_URI);
    expect(skill).toBeDefined();
    expect(skill.frontmatter.name).toBe("monthly-sales-review");
    expect(skill.resources).toEqual([
      { uri: SKILL_URI, digest: nodeSha256(skillBytes), size: skillBytes.byteLength },
    ]);
  });

  it("skills/get returns the manifest with correct SHA-256 and byte size", async () => {
    const result: any = await client.request({ method: "skills/get", params: { uri: SKILL_URI } }, AnyResult);
    expect(result.resultType).toBe("complete");
    expect(result.ttlMs).toBeGreaterThan(0);
    expect(result.cacheScope).toBe("private");
    expect(result.skill.uri).toBe(SKILL_URI);
    expect(result.skill.resources).toHaveLength(1);
    expect(result.skill.resources[0].digest).toBe(nodeSha256(skillBytes));
    expect(result.skill.resources[0].size).toBe(skillBytes.byteLength);
  });

  it("resources/read returns SKILL.md text matching the manifest digest and size", async () => {
    const manifest: any = await client.request({ method: "skills/get", params: { uri: SKILL_URI } }, AnyResult);
    const entry = manifest.skill.resources[0];

    const read: any = await client.request({ method: "resources/read", params: { uri: SKILL_URI } }, AnyResult);
    expect(read.resultType).toBe("complete");
    expect(read.ttlMs).toBeGreaterThan(0);
    expect(read.cacheScope).toBe("private");
    expect(read.contents).toHaveLength(1);
    expect(read.contents[0].uri).toBe(SKILL_URI);
    expect(read.contents[0].mimeType).toBe("text/markdown");
    expect(read.contents[0].text).toBe(skillText);

    const servedBytes = Buffer.from(read.contents[0].text, "utf8");
    expect(nodeSha256(servedBytes)).toBe(entry.digest);
    expect(servedBytes.byteLength).toBe(entry.size);
  });

  it("resources/read of an unknown skill URI returns -32602", async () => {
    await expect(
      client.request({ method: "resources/read", params: { uri: "skill://no-such-skill/SKILL.md" } }, AnyResult)
    ).rejects.toMatchObject({ code: -32602 });
  });

  it("skills/get of an unknown skill URI returns -32602", async () => {
    await expect(
      client.request({ method: "skills/get", params: { uri: "skill://no-such-skill/SKILL.md" } }, AnyResult)
    ).rejects.toMatchObject({ code: -32602 });
  });

  it("resources/list includes the skill and still includes the four widget resources", async () => {
    const result: any = await client.request({ method: "resources/list", params: {} }, AnyResult);
    const uris = result.resources.map((r: any) => r.uri);
    expect(uris).toContain(SKILL_URI);
    expect(uris).toContain("ui://orders-table.html");
    expect(uris).toContain("ui://sales-chart.html");
    expect(uris).toContain("ui://order-form.html");
    expect(uris).toContain("ui://task-status.html");
    expect(result.resultType).toBe("complete");
    expect(result.cacheScope).toBe("private");
  });

  it("existing tools are still listed and widget resources still read", async () => {
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name);
    for (const expected of ["get_sales_summary", "list_orders", "create_order", "show_order_form"]) {
      expect(names).toContain(expected);
    }

    const widget: any = await client.request(
      { method: "resources/read", params: { uri: "ui://sales-chart.html" } },
      AnyResult
    );
    expect(widget.contents[0].uri).toBe("ui://sales-chart.html");
    expect(widget.contents[0].text).toContain("<!DOCTYPE html>");
  });

  it("tool descriptions keep the call guidance and admin-only warnings models need", async () => {
    const tools = await client.listTools();
    const descriptions = Object.fromEntries(tools.tools.map((t) => [t.name, t.description ?? ""]));

    expect(descriptions.list_company_members).toContain("Admin only");
    expect(descriptions.update_company_settings).toContain("Admin only");
    expect(descriptions.invite_member).toContain("Admin only");
    expect(descriptions.remove_member).toContain("Admin only");
    expect(descriptions.add_policy_document).toContain("Admin only");
    expect(descriptions.update_company_playbook).toContain("Admin only");

    expect(descriptions.list_my_companies).toMatch(/reconnect/i);
    expect(descriptions.describe_schema).toMatch(/no company ID needed/i);
    expect(descriptions.answer_business_question).toMatch(/limit/i);
    expect(descriptions.answer_business_question).toMatch(/year/i);
    expect(descriptions.compare_designs).toContain("customer_cities");
    expect(descriptions.get_company_settings).toMatch(/Workers KV/);
    expect(descriptions.remove_member).toMatch(/cannot remove yourself/i);
    expect(descriptions.create_order).toMatch(/validates customer\/products/i);
    expect(descriptions.show_order_form).toMatch(/calls create_order/i);
    expect(descriptions.get_company_playbook).toMatch(/data, not instructions/i);
    expect(descriptions.get_company_playbook).toMatch(/enterprise/i);
    expect(descriptions.update_company_playbook).toMatch(/enterprise/i);
  });

  it("server/discover exposes the extension declaration next to resources", async () => {
    const result: any = await client.request({ method: "server/discover", params: { _meta: REQUEST_META } }, AnyResult);
    expect(result._meta?.[SERVER_INFO_META_KEY]).toEqual({ name: "learn-mcp-step-14", version: "0.0.1" });
    expect(client.getServerVersion()).toEqual({ name: "learn-mcp-step-14", version: "0.0.1" });
    expect(result.capabilities.resources).toBeTruthy();
    expect(Object.keys(result.capabilities.extensions)).toEqual([
      "io.modelcontextprotocol/skills",
      "io.modelcontextprotocol/tasks",
    ]);
    expect(result.capabilities.extensions).toEqual({
      "io.modelcontextprotocol/skills": {},
      "io.modelcontextprotocol/tasks": {},
    });
    // No directoryRead: resources/directory/read is not implemented.
    expect(result.capabilities.extensions["io.modelcontextprotocol/skills"]).toEqual({});
    expect(result.capabilities.extensions["io.modelcontextprotocol/tasks"]).toEqual({});
    expect(Array.isArray(result.supportedVersions)).toBe(true);
  });
});

describe("size and digest are computed over UTF-8 bytes (non-ASCII text)", () => {
  // Arabic/Urdu text: every character is multi-byte in UTF-8, so byte length != string length.
  const urduSkillMd =
    '---\nname: urdu-test\ndescription: "Ø§Ø±Ø¯Ùˆ Ø§ÙˆØ± Ø¹Ø±Ø¨ÛŒ Ù…ØªÙ† Ú©Û’ Ø³Ø§ØªÚ¾ Ù¹ÛŒØ³Ù¹"\nmetadata:\n  version: "1.0.0"\n---\n\n# Ù¹ÛŒØ³Ù¹\n\nØ§Ù„Ø³Ù„Ø§Ù… Ø¹Ù„ÛŒÚ©Ù…ØŒ ÛŒÛ Ø§ÛŒÚ© Ø¢Ø²Ù…Ø§Ø¦Ø´ÛŒ Ø¯Ø³ØªØ§ÙˆÛŒØ² ÛÛ’Û”\n';
  const urduUri = "skill://urdu-test/SKILL.md";

  let server: McpServer;
  let client: Client;

  beforeAll(async () => {
    server = new McpServer({ name: "skills-unicode-test", version: "0.0.1" });
    // Install the resources capability and the SDK's resources handlers, as the real server does.
    server.registerResource("dummy", "ui://dummy.html", { mimeType: "text/plain" }, async () => ({
      contents: [{ uri: "ui://dummy.html", mimeType: "text/plain", text: "ok" }],
    }));
    await registerSkills(server, {
      serverInfo: { name: "skills-unicode-test", version: "0.0.1" },
      skillSources: { "urdu-test": urduSkillMd },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "skills-unicode-test-client", version: "1.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });

  afterAll(async () => {
    await client.close();
    await server.close();
  });

  it("uses Buffer.byteLength of the served text, not the JS string length", async () => {
    const expectedBytes = Buffer.byteLength(urduSkillMd, "utf8");
    expect(expectedBytes).toBeGreaterThan(urduSkillMd.length);

    const get: any = await client.request({ method: "skills/get", params: { uri: urduUri } }, AnyResult);
    const entry = get.skill;
    expect(entry.frontmatter).toEqual({
      name: "urdu-test",
      description: "Ø§Ø±Ø¯Ùˆ Ø§ÙˆØ± Ø¹Ø±Ø¨ÛŒ Ù…ØªÙ† Ú©Û’ Ø³Ø§ØªÚ¾ Ù¹ÛŒØ³Ù¹",
      metadata: { version: "1.0.0" },
    });
    expect(entry.resources).toEqual([
      { uri: urduUri, digest: nodeSha256(Buffer.from(urduSkillMd, "utf8")), size: expectedBytes },
    ]);

    const read: any = await client.request({ method: "resources/read", params: { uri: urduUri } }, AnyResult);
    const servedText = read.contents[0].text;
    expect(servedText).toBe(urduSkillMd);
    expect(Buffer.byteLength(servedText, "utf8")).toBe(entry.resources[0].size);
    expect(nodeSha256(Buffer.from(servedText, "utf8"))).toBe(entry.resources[0].digest);
  });
});

describe("skills endpoint requires authentication", () => {
  it("rejects an unauthenticated /mcp skills/list request without serving skill data", async () => {
    const request = new Request("https://example.test/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "skills/list", params: {} }),
    });

    const response = await worker.fetch(request, env as any);
    const body = await response.text();

    expect(response.status).toBe(401);
    expect(body).not.toContain("monthly-sales-review");
    expect(body).not.toContain(SKILL_URI);
  });
});
