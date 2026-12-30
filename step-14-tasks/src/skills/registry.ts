/**
 * Skills over MCP (`io.modelcontextprotocol/skills`) registry.
 *
 * Pure helpers that turn a SKILL.md string into the Skill entry shape the
 * extension defines: verbatim frontmatter plus a complete file manifest whose
 * digests and sizes are computed from the same bytes served by resources/read.
 * The wire handlers live in serve.ts; keeping this file free of SDK imports
 * lets tests check digests against the file on disk.
 */

export interface SkillManifestEntry {
  uri: string;
  /** `sha256:` followed by 64 lowercase hex digits of the raw bytes. */
  digest: string;
  /** Length in bytes of the raw content the digest covers. */
  size: number;
}

export interface SkillFrontmatter {
  name: string;
  description: string;
  [key: string]: unknown;
}

export interface SkillEntry {
  uri: string;
  frontmatter: SkillFrontmatter;
  resources: SkillManifestEntry[];
}

export interface SkillFile {
  uri: string;
  mimeType: string;
  text: string;
}

export interface Skill {
  name: string;
  entry: SkillEntry;
  /** Every file of the skill by resource URI (only SKILL.md for now). */
  files: Map<string, SkillFile>;
}

/**
 * Parse the small YAML subset used by SKILL.md frontmatter: scalar
 * `key: value` lines and one level of indented `key: value` map. Quotes around
 * a value are removed; everything else is kept as a string, which is what the
 * extension wants (frontmatter passes through verbatim).
 */
export function parseFrontmatter(text: string): { frontmatter: Record<string, unknown>; body: string } {
  const lines = text.split(/\r?\n/);
  if (lines[0] !== "---") {
    throw new Error("SKILL.md must start with a YAML frontmatter block (---)");
  }
  const end = lines.indexOf("---", 1);
  if (end === -1) {
    throw new Error("SKILL.md frontmatter is missing its closing ---");
  }

  const frontmatter: Record<string, unknown> = {};
  let currentMap: Record<string, string> | null = null;

  for (const line of lines.slice(1, end)) {
    if (line.trim() === "" || line.trim().startsWith("#")) continue;

    if (/^\s+/.test(line) && currentMap) {
      // Indented line: a key inside the map opened by the previous `key:` line.
      const idx = line.indexOf(":");
      if (idx === -1) throw new Error(`Invalid frontmatter line: ${line}`);
      currentMap[line.slice(0, idx).trim()] = unquote(line.slice(idx + 1).trim());
      continue;
    }

    const idx = line.indexOf(":");
    if (idx === -1) throw new Error(`Invalid frontmatter line: ${line}`);
    const key = line.slice(0, idx).trim();
    const raw = line.slice(idx + 1).trim();

    if (raw === "") {
      // An empty value opens a nested map (for example `metadata:`).
      currentMap = {};
      frontmatter[key] = currentMap;
    } else {
      currentMap = null;
      frontmatter[key] = unquote(raw);
    }
  }

  return { frontmatter, body: lines.slice(end + 1).join("\n") };
}

function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1);
    }
  }
  return value;
}

/**
 * SHA-256 of the UTF-8 bytes of `text`, formatted as `sha256:{hex}`.
 */
export async function sha256Digest(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(hash as ArrayBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `sha256:${hex}`;
}

/**
 * Build the skill entry and file table for one SKILL.md.
 * The folder name (`name`) must equal the frontmatter `name` so the last
 * segment of the skill URI matches the skill name, as the extension requires.
 */
export async function buildSkill(name: string, skillMdText: string): Promise<Skill> {
  const { frontmatter } = parseFrontmatter(skillMdText);

  if (typeof frontmatter.name !== "string" || typeof frontmatter.description !== "string") {
    throw new Error("SKILL.md frontmatter must contain name and description");
  }
  if (frontmatter.name !== name) {
    throw new Error(`Skill folder "${name}" does not match frontmatter name "${frontmatter.name}"`);
  }

  const uri = `skill://${name}/SKILL.md`;
  const size = new TextEncoder().encode(skillMdText).byteLength;
  const digest = await sha256Digest(skillMdText);

  return {
    name,
    entry: {
      uri,
      frontmatter: frontmatter as SkillFrontmatter,
      resources: [{ uri, digest, size }],
    },
    files: new Map([[uri, { uri, mimeType: "text/markdown", text: skillMdText }]]),
  };
}

export function listSkillEntries(skills: Map<string, Skill>): SkillEntry[] {
  return [...skills.values()].map((skill) => skill.entry);
}

export function findSkillEntry(skills: Map<string, Skill>, uri: string): SkillEntry | undefined {
  return [...skills.values()].map((skill) => skill.entry).find((entry) => entry.uri === uri);
}

export function readSkillFile(skills: Map<string, Skill>, uri: string): SkillFile | undefined {
  for (const skill of skills.values()) {
    const file = skill.files.get(uri);
    if (file) return file;
  }
  return undefined;
}
