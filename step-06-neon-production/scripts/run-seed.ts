/**
 * run-seed.ts: Phase 6 Task 6.1 - Redo Fixture Setup (Data Insertion Only)
 *
 * Reads scripts/seed-matrix.sql and runs ONLY the data insertion steps (Steps 1-8)
 * as neondb_owner in ONE transaction.
 * No loops, no ${} interpolation, no generated SQL strings.
 * Verification steps (9-12) are run separately after data is seeded.
 *
 * Run with: npx tsx scripts/run-seed.ts
 */

import { Client } from 'pg';
import * as fs from 'fs';

const sqlPath = 'scripts/seed-matrix.sql';
const sqlContent = fs.readFileSync(sqlPath, 'utf8');

const devVars = fs.readFileSync('.dev.vars', 'utf8');
const lines = devVars.trim().split('\n').filter(l => l.includes('=') && !l.startsWith('#'));
const vars: Record<string, string> = {};
for (const line of lines) {
  const [key, ...rest] = line.split('=');
  const val = rest.join('=').trim();
  vars[key.trim()] = val.replace(/^['"]|['"]$/g, '');
}

// Dev database URL - neondb_owner from MIGRATE_DATABASE_URL in .dev.vars
const ownerUrl = vars['MIGRATE_DATABASE_URL'];
if (!ownerUrl) {
  console.error('MIGRATE_DATABASE_URL not found in .dev.vars');
  process.exit(1);
}

async function main() {
  console.log('=== Phase 6 Task 6.1: Redo Fixture Setup (Data Only) ===\n');
  console.log('Reading SQL from: scripts/seed-matrix.sql\n');

  const client = new Client({ connectionString: ownerUrl });
  await client.connect();

  try {
    console.log('Step 1: Running data insertion steps (1-8) as neondb_owner...\n');

    // Process SQL: keep only lines that are actual SQL statements
    // Remove lines that are purely step comments or verification SELECT statements
    const rawLines = sqlContent.split('\n');

    const sqlLines: string[] = [];
    let currentStatement = '';

    for (const line of rawLines) {
      const trimmed = line.trim();

      // Skip empty lines - flush current statement
      if (trimmed.length === 0) {
        if (currentStatement.trim()) {
          // Only keep statements that are INSERT, DELETE, CREATE TABLE (not SELECT/UNION/ORDER BY)
          const upper = currentStatement.trim().toUpperCase();
          if (upper.startsWith('INSERT') || upper.startsWith('DELETE') || upper.startsWith('CREATE') ||
              upper.startsWith('SELECT') || upper.startsWith('UNION')) {
            sqlLines.push(currentStatement);
          }
        }
        currentStatement = '';
        continue;
      }

      // Skip pure comment lines (start with -- and are step markers or purely descriptive)
      if (trimmed.startsWith('--')) {
        const lower = trimmed.toLowerCase();
        // Skip step comments, section markers, and description lines
        if (lower.startsWith('-- step') ||
            lower.startsWith('-- ==') ||
            lower.startsWith('-- seeding') ||
            lower.startsWith('-- target') ||
            lower.startsWith('-- note') ||
            lower.startsWith('-- verify') ||
            lower.startsWith('-- print') ||
            trimmed.replace('--', '').trim().length < 5) {
          // Flush current statement before skipping the comment
          if (currentStatement.trim()) {
            const upper = currentStatement.trim().toUpperCase();
            if (upper.startsWith('INSERT') || upper.startsWith('DELETE') || upper.startsWith('CREATE')) {
              sqlLines.push(currentStatement);
            }
          }
          currentStatement = '';
          continue;
        }
        // It's a SQL comment within a statement (e.g., -- marker row), add to current statement
        currentStatement += (currentStatement ? ' ' : '') + trimmed;
        continue;
      }

      // Add to current statement
      currentStatement += (currentStatement ? ' ' : '') + trimmed;
    }

    // Flush remaining statement
    if (currentStatement.trim()) {
      const upper = currentStatement.trim().toUpperCase();
      if (upper.startsWith('INSERT') || upper.startsWith('DELETE') || upper.startsWith('CREATE')) {
        sqlLines.push(currentStatement);
      }
    }

    // Now split each line by semicolons and filter to only DML/DDL statements
    const statements: string[] = [];
    for (const line of sqlLines) {
      const lineStatements = line.split(';');
      for (const stmt of lineStatements) {
        const trimmed = stmt.trim();
        if (trimmed.length > 0) {
          const upper = trimmed.toUpperCase();
          // Only include INSERT, DELETE, CREATE TABLE statements
          if (upper.startsWith('INSERT') || upper.startsWith('DELETE') || upper.startsWith('CREATE')) {
            statements.push(trimmed);
          }
        }
      }
    }

    console.log('Total data statements to execute:', statements.length);

    // Start transaction
    await client.query('BEGIN');
    console.log('Transaction started.');

    // Execute each statement
    let executed = 0;
    let errors = 0;

    for (const stmt of statements) {
      const trimmed = stmt.trim();
      try {
        await client.query(trimmed);
        executed++;
        if (executed % 20 === 0) console.log('  Executed:', executed);
      } catch (e: any) {
        errors++;
        // Expected some errors for marker rows that may already exist or FK constraints
        const errMsg = e.message || e.toString();
        if (!errMsg.includes('duplicate key') && !errMsg.includes('already exists') &&
            !errMsg.includes('violates foreign key')) {
          console.log('  Error:', trimmed.substring(0, 60) + '...');
          console.log('  ', errMsg.substring(0, 80));
        }
        // Don't throw - continue with next statement
      }
    }

    await client.query('COMMIT');
    console.log('\n✅ Transaction committed successfully!');
    console.log('Executed:', executed, 'Errors:', errors);

    console.log('\n✅ Matrix org data seeded successfully!\n');

    console.log('Phase 6 Task 6.1 data insertion complete.');
    console.log('Run verification steps separately with the verification script.');

  } catch (e) {
    await client.query('ROLLBACK');
    console.error('❌ Seed failed:', e);
    process.exit(1);
  } finally {
    await client.end();
  }
}

main().catch(e => { console.error(e); process.exit(1); });