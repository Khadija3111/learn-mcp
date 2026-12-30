import type {
  McpServer,
  ServerExtension,
  ServerExtensionContext,
} from "@modelcontextprotocol/server";
import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import {
  GetSkillRequestParamsSchema,
  ListSkillsRequestParamsSchema,
} from "@modelcontextprotocol/core/ext/skills";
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

/**
 * Log each skills call with only the JSON-RPC method and the skill URI, so
 * `wrangler tail` shows skill traffic without ever printing company text.
 */
function logSkillCall(method: string, uri?: string): void {
  const entry: Record<string, string> = { event: "skills", method };
  if (uri !== undefined) entry.uri = uri;
  console.log(JSON.stringify(entry));
}

export interface RegisterSkillsOptions {
  serverInfo: { name: string; version: string };
  skillSources?: Record<string, string>;
  /** Per-request tenant context. When present with a playbook store, shared-tier callers also get company-playbook. */
  tenant?: TenantContext;
  playbookStore?: PlaybookStore;
}

type SkillsTarget = Pick<ServerExtensionContext, "setRequestHandler" | "use">;

function requestUri(request: { params?: unknown }): string | undefined {
  const params = request.params;
  if (typeof params !== "object" || params === null) return undefined;
  const uri = (params as { uri?: unknown }).uri;
  return typeof uri === "string" ? uri : undefined;
}

async function prepareSkills(opts: RegisterSkillsOptions): Promise<{
  callerSkills: () => Promise<Map<string, Skill>>;
}> {
  const sources = opts.skillSources ?? { "monthly-sales-review": monthlySalesReviewMd };

  const sharedSkills = new Map<string, Skill>();
  for (const [name, text] of Object.entries(sources)) {
    sharedSkills.set(name, await buildSkill(name, text));
  }

  async function callerSkills(): Promise<Map<string, Skill>> {
    const map = new Map(sharedSkills);
    if (opts.tenant && opts.playbookStore && opts.tenant.tier !== "enterprise") {
      let row: CompanyPlaybookRow | null = null;
      try {
        row = await opts.playbookStore.load(opts.tenant);
      } catch {
        console.error(JSON.stringify({ event: "skills", method: "playbook_load_error" }));
        row = null;
      }
      const companySkill = await buildSkill("company-playbook", buildCompanyPlaybookMarkdown(row));
      map.set("company-playbook", companySkill);
    }
    return map;
  }

  return { callerSkills };
}

function installSkills(target: SkillsTarget, callerSkills: () => Promise<Map<string, Skill>>): void {
  target.setRequestHandler(
    "skills/list",
    { params: ListSkillsRequestParamsSchema },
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

  target.setRequestHandler(
    "skills/get",
    { params: GetSkillRequestParamsSchema },
    async (params: { uri?: unknown }) => {
      const uri = typeof params?.uri === "string" ? params.uri : undefined;
      logSkillCall("skills/get", uri);
      if (uri === undefined) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "skills/get requires params.uri");
      }
      const skills = await callerSkills();
      const entry = findSkillEntry(skills, uri);
      if (!entry) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, `No skill is served at ${uri}`);
      }
      return {
        resultType: "complete",
        skill: entry,
        ttlMs: SKILL_TTL_MS,
        cacheScope: "private",
      };
    }
  );

  target.use("resources/read", async (request, requestCtx, next) => {
    const uri = requestUri(request);
    if (uri !== undefined && uri.startsWith("skill://")) {
      logSkillCall("resources/read", uri);
      const skills = await callerSkills();
      const file = readSkillFile(skills, uri);
      if (!file) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Resource ${uri} not found`);
      }
      return {
        resultType: "complete",
        contents: [{ uri: file.uri, mimeType: file.mimeType, text: file.text }],
        ttlMs: SKILL_TTL_MS,
        cacheScope: "private",
      };
    }
    return next(request, requestCtx);
  });

  target.use("resources/list", async (request, requestCtx, next) => {
    logSkillCall("resources/list");
    const skills = await callerSkills();
    const original = (await next(request, requestCtx)) as {
      resources?: unknown[];
      nextCursor?: string;
    };
    const skillResources = [...skills.values()].map((skill) => ({
      uri: skill.entry.uri,
      name: skill.entry.frontmatter.name,
      description: skill.entry.frontmatter.description,
      mimeType: "text/markdown",
    }));
    return {
      resultType: "complete",
      resources: [...skillResources, ...(original.resources ?? [])],
      ...(original.nextCursor ? { nextCursor: original.nextCursor } : {}),
      ttlMs: SKILL_TTL_MS,
      cacheScope: "private",
    };
  });
}

/**
 * Build the Skills over MCP extension for an MCP SDK v2 server.
 *
 * `skills/list` and `skills/get` are custom request handlers; `resources/read`
 * and `resources/list` are middleware so `skill://` URIs are answered here
 * while everything else (the ui:// widget bundles) falls through to the
 * handlers McpServer registers.
 */
export async function createSkillsExtension(opts: RegisterSkillsOptions): Promise<ServerExtension> {
  const { callerSkills } = await prepareSkills(opts);
  return {
    id: SKILLS_EXTENSION,
    setup(ctx: ServerExtensionContext) {
      installSkills(ctx, callerSkills);
    },
  };
}

/**
 * Compatibility helper for plain servers without extensions (used by the
 * unicode registry test): installs the same handlers directly on the
 * low-level Server before connect().
 */
export async function registerSkills(
  server: McpServer,
  opts: RegisterSkillsOptions
): Promise<void> {
  const { callerSkills } = await prepareSkills(opts);
  const lowLevel = server.server as unknown as SkillsTarget & {
    registerCapabilities(capabilities: { extensions: Record<string, Record<string, never>> }): void;
  };
  lowLevel.registerCapabilities({ extensions: { [SKILLS_EXTENSION]: {} } });
  installSkills(lowLevel, callerSkills);
}

