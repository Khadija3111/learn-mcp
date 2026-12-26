#!/usr/bin/env node
/**
 * Migration runner for the shared step-11 Neon branch configured in `.dev.vars` (owner role only).
 * - Reads MIGRATE_DATABASE_URL from .dev.vars (never printed)
 * - Applies numbered SQL files from db/migrations/ in order
 * - Records each applied migration in schema_migrations
 * - Forward-only (no down, no reset)
 * - Does NOT touch the enterprise database
 */

import { Client } from 'pg';
import { readFileSync, readdirSync } from 'fs';
import { join, extname } from 'path';

function readDevVars() {
  const text = readFileSync('.dev.vars', 'utf8');
  const vars = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (match) vars[match[1]] = match[2].trim();
  }
  return vars;
}

async function main() {
  const { MIGRATE_DATABASE_URL } = readDevVars();
  if (!MIGRATE_DATABASE_URL) {
    console.error('MIGRATE_DATABASE_URL is missing from .dev.vars');
    process.exit(1);
  }

  const url = new URL(MIGRATE_DATABASE_URL);
  console.log('Shared DB migration run');
  console.log(`  Host: ${url.hostname}`);
  console.log(`  Database: ${url.pathname.slice(1)}`);
  console.log(`  User: ${url.username}`);

  const client = new Client({ connectionString: MIGRATE_DATABASE_URL });
  await client.connect();

  try {
    const { rows: who } = await client.query('SELECT current_user, current_database()');
    console.log(`  Connected as: ${who[0].current_user} on ${who[0].current_database}`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ DEFAULT now()
      );
    `);

    const { rows: applied } = await client.query('SELECT version FROM public.schema_migrations ORDER BY version');
    const appliedVersions = new Set(applied.map((r) => r.version));
    console.log(`Already applied: ${appliedVersions.size} migration(s)`);

    const migrationsDir = join(process.cwd(), 'db', 'migrations');
    const files = readdirSync(migrationsDir)
      .filter((f) => extname(f) === '.sql')
      .sort();

    for (const file of files) {
      const version = file.replace('.sql', '');
      if (appliedVersions.has(version)) {
        console.log(`Skipping ${file} (already applied)`);
        continue;
      }

      const sql = readFileSync(join(migrationsDir, file), 'utf-8');
      console.log(`Applying ${file}...`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO public.schema_migrations (version) VALUES ($1)', [version]);
        await client.query('COMMIT');
        console.log(`Applied ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        console.error(`Failed to apply ${file}:`, err.message);
        throw err;
      }
    }

    console.log('All migrations applied.');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err.message);
  process.exit(1);
});
