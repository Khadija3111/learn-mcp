#!/usr/bin/env node
/**
 * Migration runner for Neon Postgres (shared + enterprise).
 * - Creates schema_migrations table if it doesn't exist
 * - Applies numbered SQL files from db/migrations/ in order
 * - Records each applied migration in schema_migrations
 * - Forward-only (no down, no reset)
 * - Uses DATABASE_URL and STEP_7_DATABASE_URL_ENTERPRISE from .dev.vars
 * - Prints host, database, current_user before applying anything
 */

import { Pool } from 'pg';
import { readFileSync, readdirSync } from 'fs';
import { join, extname } from 'path';

async function runMigrationsOnDatabase(connectionString, label) {
  console.log(`\n📦 Running migrations on ${label}...`);

  const url = new URL(connectionString);
  console.log(`   Host: ${url.hostname}`);
  console.log(`   Database: ${url.pathname.slice(1)}`);
  console.log(`   User: ${url.username}`);

  const pool = new Pool({ connectionString });

  try {
    // Test connection and show current_user
    const { rows: userRows } = await pool.query('SELECT current_user, current_database()');
    console.log(`   Connected as: ${userRows[0].current_user} on ${userRows[0].current_database}`);

    // Create schema_migrations table if it doesn't exist
    await pool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ DEFAULT now()
      );
    `);

    // Get already-applied migrations
    const { rows: applied } = await pool.query('SELECT version FROM schema_migrations ORDER BY version');
    const appliedVersions = new Set(applied.map(r => r.version));
    console.log(`📋 Already applied: ${appliedVersions.size} migration(s)`);

    // Read migration files from db/migrations
    const migrationsDir = join(process.cwd(), 'db', 'migrations');
    let files;
    try {
      files = readdirSync(migrationsDir)
        .filter(f => extname(f) === '.sql')
        .sort();
    } catch {
      console.log('📁 No db/migrations directory found. Skipping.');
      await pool.end();
      return;
    }

    if (files.length === 0) {
      console.log('📭 No migration files found in db/migrations/');
      await pool.end();
      return;
    }

    // Apply each migration in a transaction
    for (const file of files) {
      const version = file.replace('.sql', '');
      if (appliedVersions.has(version)) {
        console.log(`⏭️  Skipping ${file} (already applied)`);
        continue;
      }

      const sql = readFileSync(join(migrationsDir, file), 'utf-8');
      console.log(`▶️  Applying ${file}...`);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
        await client.query('COMMIT');
        console.log(`✅ Applied ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        console.error(`❌ Failed to apply ${file}:`, err.message);
        throw err;
      } finally {
        client.release();
      }
    }

    console.log(`✅ All migrations applied to ${label}`);
  } finally {
    await pool.end();
    console.log('🔌 Connection closed');
  }
}

async function main() {
  const { DATABASE_URL, STEP_7_DATABASE_URL_ENTERPRISE } = process.env;

  if (!DATABASE_URL) {
    console.error("❌ DATABASE_URL not set in .dev.vars");
    process.exit(1);
  }

  if (!STEP_7_DATABASE_URL_ENTERPRISE) {
    console.error("❌ STEP_7_DATABASE_URL_ENTERPRISE not set in .dev.vars");
    process.exit(1);
  }

  console.log("🚀 Starting multi-tenant migration run...\n");

  // Run on shared Neon database
  await runMigrationsOnDatabase(DATABASE_URL, "Shared Neon Database");

  // Run on enterprise Neon database
  await runMigrationsOnDatabase(STEP_7_DATABASE_URL_ENTERPRISE, "Enterprise Neon Database");

  console.log("\n🎉 All migrations completed successfully!");
}

main().catch(err => {
  console.error("\n💥 Migration failed:", err.message);
  process.exit(1);
});