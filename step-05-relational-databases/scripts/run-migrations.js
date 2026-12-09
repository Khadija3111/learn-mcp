#!/usr/bin/env node
/**
 * Migration runner for Neon Postgres.
 * - Creates schema_migrations table if it doesn't exist
 * - Applies numbered SQL files from db/migrations/ in order
 * - Records each applied migration in schema_migrations
 * - Forward-only (no down, no reset)
 * - Uses MIGRATE_DATABASE_URL from .dev.vars (owner role, direct connection)
 * - Prints host, database, current_user before applying anything
 */

import { Pool } from 'pg';
import { readFileSync, readdirSync } from 'fs';
import { join, extname } from 'path';

async function main() {
  const migrateUrl = process.env.MIGRATE_DATABASE_URL;
  if (!migrateUrl) {
    console.error('❌ MIGRATE_DATABASE_URL not set. Add it to .dev.vars');
    process.exit(1);
  }

  // Parse URL to show host/database/user before connecting
  const url = new URL(migrateUrl);
  console.log('🔗 Connecting to:');
  console.log(`   Host: ${url.hostname}`);
  console.log(`   Database: ${url.pathname.slice(1)}`);
  console.log(`   User: ${url.username}`);

  const pool = new Pool({ connectionString: migrateUrl });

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

    // Read migration files
    const migrationsDir = join(process.cwd(), 'db', 'migrations');
    let files;
    try {
      files = readdirSync(migrationsDir)
        .filter(f => extname(f) === '.sql')
        .sort();
    } catch {
      console.log('📁 No db/migrations directory yet. Create it and add .sql files.');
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

    console.log('🎉 All migrations applied successfully');
  } finally {
    await pool.end();
    console.log('🔌 Connection closed');
  }
}

main().catch(err => {
  console.error('💥 Migration failed:', err.message);
  process.exit(1);
});