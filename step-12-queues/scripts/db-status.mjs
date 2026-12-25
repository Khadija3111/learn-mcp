import { Client } from "pg";
import fs from "node:fs";

const devVars = fs.readFileSync(".dev.vars", "utf8");
const ownerUrl = devVars.match(/^MIGRATE_DATABASE_URL=(.+)$/m)?.[1].trim();
if (!ownerUrl) throw new Error("MIGRATE_DATABASE_URL is missing from .dev.vars");

const client = new Client({ connectionString: ownerUrl });
await client.connect();
try {
  const who = await client.query("SELECT current_user, current_database()");
  console.log("Connected as:", who.rows[0].current_user, "on", who.rows[0].current_database);

  const migrations = await client.query(
    "SELECT version FROM public.schema_migrations ORDER BY version"
  ).catch(() => ({ rows: [] }));
  console.log("Applied migrations:", migrations.rows.map((r) => r.version));

  const tables = await client.query(`
    SELECT c.relname AS table_name,
           c.relrowsecurity AS rls_enabled,
           c.relforcerowsecurity AS rls_forced
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
    ORDER BY c.relname
  `);
  console.log("Public tables:", tables.rows);

  const playbook = await client.query(
    "SELECT to_regclass('public.company_playbook') AS table_name"
  );
  console.log("company_playbook:", playbook.rows[0].table_name);
} finally {
  await client.end();
}
