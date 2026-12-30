import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const stepRoot = join(here, "..");
const repoRoot = join(stepRoot, "..");

function migrationFiles(stepDir: string): string[] {
  return readdirSync(join(repoRoot, stepDir, "db", "migrations"))
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

function migrationSql(stepDir: string, name: string): string {
  return readFileSync(join(repoRoot, stepDir, "db", "migrations", name), "utf8");
}

function normalizedSql(stepDir: string, name: string): string {
  return migrationSql(stepDir, name)
    .split(/\r?\n/)
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n")
    .replace(/\s+/g, " ")
    .trim();
}

describe("012_sales_report_tasks migration compatibility", () => {
  it("is the next migration after 011 and leaves earlier steps' migrations untouched", () => {
    const step11 = migrationFiles("step-11-durable-objects");
    const step12 = migrationFiles("step-12-queues");
    const step13 = migrationFiles("step-13-cloudflare-workflows");
    const step14 = migrationFiles("step-14-tasks");

    expect(step11.at(-1)).toMatch(/^009_/);
    expect(step12.at(-1)).toMatch(/^010_/);
    expect(step13.at(-1)).toMatch(/^011_/);
    expect(step13).not.toContain("012_sales_report_tasks.sql");
    expect(step14).toEqual([...step13, "012_sales_report_tasks.sql"]);
    expect(step14.indexOf("012_sales_report_tasks.sql")).toBe(step14.length - 1);

    // Every migration carried over from steps 11 to 13 keeps the same SQL.
    for (const name of step13) {
      expect(step14).toContain(name);
      expect(normalizedSql("step-14-tasks", name)).toBe(
        normalizedSql("step-13-cloudflare-workflows", name)
      );
    }
    for (const name of step12) {
      expect(step13).toContain(name);
      expect(normalizedSql("step-13-cloudflare-workflows", name)).toBe(
        normalizedSql("step-12-queues", name)
      );
    }
    for (const name of step11) {
      expect(step12).toContain(name);
      expect(normalizedSql("step-12-queues", name)).toBe(
        normalizedSql("step-11-durable-objects", name)
      );
    }
  });

  it("only adds the new tasks table, index, policy and grants without altering shared resources", () => {
    const sql = migrationSql("step-14-tasks", "012_sales_report_tasks.sql");

    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.sales_report_tasks/i);
    expect(sql).toMatch(
      /CREATE INDEX IF NOT EXISTS sales_report_tasks_org_started_by_created_idx\s+ON public\.sales_report_tasks/i
    );
    expect(sql).toMatch(/ALTER TABLE public\.sales_report_tasks ENABLE ROW LEVEL SECURITY/i);
    expect(sql).toMatch(/ALTER TABLE public\.sales_report_tasks FORCE ROW LEVEL SECURITY/i);
    expect(sql).toMatch(/CREATE POLICY org_isolation\s+ON public\.sales_report_tasks/i);
    expect(sql).toMatch(
      /GRANT SELECT, INSERT, UPDATE ON public\.sales_report_tasks TO step06_connector/i
    );

    // No destructive or shared-resource statements of any kind.
    expect(sql).not.toMatch(/\bDROP\s+(TABLE|INDEX|POLICY|ROLE|SCHEMA|DATABASE|VIEW|FUNCTION)\b/i);
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(sql).not.toMatch(/\bTRUNCATE\s+(TABLE\s+)?public\./i);
    expect(sql).not.toMatch(/(^|;)\s*TRUNCATE\b/im);
    expect(sql).not.toMatch(/\bALTER\s+TABLE\s+(?!public\.sales_report_tasks\b)/i);
    expect(sql).not.toMatch(/\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:ROLE|DATABASE|SCHEMA|EXTENSION)\b/i);
    expect(sql).not.toMatch(/\b(GRANT|REVOKE)\b[^;]*\bON\s+(?:ALL\s+TABLES\s+IN\s+SCHEMA\s+public|public\.(?!sales_report_tasks\b))/i);

    // REVOKE only narrows privileges on the brand-new table; it never touches existing tables.
    const revokes = sql.match(/REVOKE[^;]*;/gi) ?? [];
    expect(revokes.length).toBeGreaterThan(0);
    for (const statement of revokes) {
      expect(statement).toMatch(/ON public\.sales_report_tasks (?:TO|FROM) step06_connector/i);
    }

    // The existing reports table and its status lifecycle from 011 are not redefined.
    expect(sql).not.toMatch(/ALTER TABLE public\.reports\b/i);
    expect(sql).not.toMatch(/CREATE TABLE[^;]*\breports\b/i);
    expect(sql).not.toMatch(/public\.reports[^_]/i);
  });
});
