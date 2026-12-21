import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpError, ErrorCode, SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { buildSkill, listSkillEntries, findSkillEntry, readSkillFile, type Skill } from "./registry";
import monthlySalesReviewMd from "./monthly-sales-review/SKILL.md";
import { buildCompanyPlaybookMarkdown, type CompanyPlaybookRow, type PlaybookStore } from "../company-playbook";
import type { TenantContext } from "../tenant";

/**
 * Skills over MCP extension identifier, as defined by the ext-skills spec.
 */
export const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";

/**
 * Skill listings can differ per company (per-company skills come later), so
 * every skills result is private with a short TTL instead of being cached in
 * a shared cache.
 */
const SKILL_TTL_MS = 300_000;

type RequestHandler = (request: any, extra: any) => Promise<any> | any;

/**
 * Log each skills call with only the JSON-RPC method and the skill URI, so
 * `wrangler tail` shows skill traffic without ever printing company text.
 */
function logSkillCall(method: string, uri?: string): void {
  const entry: Record<string, string> = { event: "skills", method };
  if (uri !== undefined) entry.uri = uri;
  console.log(JSON.stringify(entry));
}

/**
 * Declare and serve Skills over MCP on an MCP SDK v1 server.
 *
 * The SDK has no skills helper, so the methods are installed as custom
 * request handlers on the low-level Server. `resources/read` and
 * `resources/list` are wrapped rather than replaced: `skill://` URIs are
 * answered here, everything else (the ui:// widget bundles) delegates to the
 * handler McpServer already registered.
 *
 * Call this AFTER the server's resources are registered and BEFORE connect():
 * registering the resources sets the `resources` capability that
 * setRequestHandler checks, and capabilities cannot be added after connect.
 */
export interface RegisterSkillsOptions {
  serverInfo: { name: string; version: string };
  skillSources?: Record<string, string>;
  /** Per-request tenant context. When present with a playbook store, shared-tier callers also get company-playbook. */
  tenant?: TenantContext;
  playbookStore?: PlaybookStore;
}

export async function registerSkills(
  server: McpServer,
  opts: RegisterSkillsOptions
): Promise<void> {
  const sources = opts.skillSources ?? { "monthly-sales-review": monthlySalesReviewMd };

  const sharedSkills = new Map<string, Skill>();
  for (const [name, text] of Object.entries(sources)) {
    sharedSkills.set(name, await buildSkill(name, text));
  }

  /**
   * Build the caller's skill map fresh on every call. Shared skills are reused,
   * but company-playbook is loaded from the caller's tenant row so a change
   * (new version/digest) is visible on the next request with no caching.
   * Enterprise tenants skip the lookup and see only the shared skill.
   */
  async function callerSkills(): Promise<Map<string, Skill>> {
    const map = new Map(sharedSkills);
    if (opts.tenant && opts.playbookStore && opts.tenant.tier !== "enterprise") {
      let row: CompanyPlaybookRow | null = null;
      try {
        row = await opts.playbookStore.load(opts.tenant);
      } catch {
        // Never log company text or database details; serve the "not configured yet" version.
        console.error(JSON.stringify({ event: "skills", method: "playbook_load_error" }));
        row = null;
      }
      const companySkill = await buildSkill("company-playbook", buildCompanyPlaybookMarkdown(row));
      map.set("company-playbook", companySkill);
    }
    return map;
  }

  const lowLevel = server.server as any;

  // Declare support for the extension alongside the server's other capabilities.
  lowLevel.registerCapabilities({ extensions: { [SKILLS_EXTENSION]: {} } });

  // The SDK installed its own resources handlers when the widgets were registered.
  const originalRead = lowLevel._requestHandlers.get("resources/read") as RequestHandler | undefined;
  const originalList = lowLevel._requestHandlers.get("resources/list") as RequestHandler | undefined;

  // --- skills/list: every skill the caller may load (flat list) ---
  lowLevel.setRequestHandler(
    z.object({ method: z.literal("skills/list"), params: z.any() }),
    async () => {
      logSkillCall("skills/list");
      const skills = await callerSkills();
      return {
        resultType: "complete",
        skills: listSkillEntries(skills),
        ttlMs: SKILL_TTL_MS,
        cacheScope: "private",
      };
    }
  );

  // --- skills/get: one skill entry by its SKILL.md URI, unknown -> -32602 ---
  lowLevel.setRequestHandler(
    z.object({ method: z.literal("skills/get"), params: z.any() }),
    async (request: any) => {
      const uri = request.params?.uri;
      logSkillCall("skills/get", typeof uri === "string" ? uri : undefined);
      if (typeof uri !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "skills/get requires params.uri");
      }
      const skills = await callerSkills();
      const entry = findSkillEntry(skills, uri);
      if (!entry) {
        throw new McpError(ErrorCode.InvalidParams, `No skill is served at ${uri}`);
      }
      return {
        resultType: "complete",
        skill: entry,
        ttlMs: SKILL_TTL_MS,
        cacheScope: "private",
      };
    }
  );

  // --- resources/read: serve skill files, delegate other URIs to the SDK handler ---
  lowLevel.setRequestHandler(
    z.object({ method: z.literal("resources/read"), params: z.any() }),
    async (request: any, extra: any) => {
      const uri = request.params?.uri;
      if (typeof uri === "string" && uri.startsWith("skill://")) {
        logSkillCall("resources/read", uri);
        const skills = await callerSkills();
        const file = readSkillFile(skills, uri);
        if (!file) {
          throw new McpError(ErrorCode.InvalidParams, `Resource ${uri} not found`);
        }
        return {
          resultType: "complete",
          contents: [{ uri: file.uri, mimeType: file.mimeType, text: file.text }],
          ttlMs: SKILL_TTL_MS,
          cacheScope: "private",
        };
      }
      if (!originalRead) {
        throw new McpError(ErrorCode.InvalidParams, `Resource ${uri} not found`);
      }
      return originalRead(request, extra);
    }
  );

  // --- resources/list: skill resources first, then the server's own resources ---
  lowLevel.setRequestHandler(
    z.object({ method: z.literal("resources/list"), params: z.any() }),
    async (request: any, extra: any) => {
      logSkillCall("resources/list");
      const skills = await callerSkills();
      const original = originalList ? await originalList(request, extra) : { resources: [] };
      const skillResources = [...skills.values()].map((skill) => ({
        uri: skill.entry.uri,
        name: skill.entry.frontmatter.name,
        description: skill.entry.frontmatter.description,
        mimeType: "text/markdown",
      }));
      return {
        resultType: "complete",
        resources: [...skillResources, ...((original?.resources as unknown[]) ?? [])],
        ...(original?.nextCursor ? { nextCursor: original.nextCursor } : {}),
        ttlMs: SKILL_TTL_MS,
        cacheScope: "private",
      };
    }
  );

  // --- server/discover: lets a 2026-07-28 client see the extension declaration.
  // SDK v1 has no `server/discover`; the versions listed are the ones it really speaks.
  lowLevel.setRequestHandler(
    z.object({ method: z.literal("server/discover"), params: z.any() }),
    async () => {
      logSkillCall("server/discover");
      return {
        supportedVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
        capabilities: lowLevel.getCapabilities(),
        serverInfo: opts.serverInfo,
      };
    }
  );
}
