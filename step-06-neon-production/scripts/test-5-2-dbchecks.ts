import { Client } from 'pg';
import * as fs from 'fs';

const devVars = fs.readFileSync('.dev.vars', 'utf8');
const lines = devVars.trim().split('\n').filter(l => l.includes('=') && !l.startsWith('#'));
const vars: Record<string, string> = {};
for (const line of lines) {
  const [key, ...rest] = line.split('=');
  const val = rest.join('=').trim();
  vars[key.trim()] = val.replace(/^['"]|['"]$/g, '');
}

const ownerUrl = vars['MIGRATE_DATABASE_URL'];
if (!ownerUrl) {
  console.error('MIGRATE_DATABASE_URL not found in .dev.vars');
  process.exit(1);
}

async function runQuery(sql: string, params: any[] = []) {
  const client = new Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    const result = await client.query(sql, params);
    return result.rows;
  } finally {
    await client.end();
  }
}

async function main() {
  console.log('=== 5.2 DB Checks (as neondb_owner) ===\n');

  // a) SECURITY DEFINER functions outside system schemas
  console.log('--- a) SECURITY DEFINER functions outside system schemas ---');
  const a = await runQuery(`
    SELECT n.nspname AS schema, p.proname AS function_name, pg_get_functiondef(p.oid) AS def
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE p.prosecdef = true
      AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
    ORDER BY n.nspname, p.proname;
  `);
  console.log('Rows:', a.length);
  if (a.length > 0) console.log('Results:', JSON.stringify(a, null, 2));

  // b) Views and materialized views outside system schemas, and any view not security_invoker
  console.log('\n--- b) Views and materialized views outside system schemas ---');
  const b1 = await runQuery(`
    SELECT n.nspname AS schema, c.relname AS view_name, c.relkind
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('v', 'm')
      AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
    ORDER BY n.nspname, c.relname;
  `);
  console.log('Views/MVs rows:', b1.length);
  if (b1.length > 0) console.log('Results:', JSON.stringify(b1, null, 2));

  const b2 = await runQuery(`
    SELECT n.nspname AS schema, c.relname AS view_name, c.relkind,
           pg_get_viewdef(c.oid) AS definition
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'v'
      AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
      AND NOT c.reloptions @> ARRAY['security_invoker=true']
    ORDER BY n.nspname, c.relname;
  `);
  console.log('Non-security_invoker views:', b2.length);
  if (b2.length > 0) console.log('Results:', JSON.stringify(b2, null, 2));

  // c) TRUNCATE privilege for step06_connector and neondb_owner on all 11 tables
  console.log('\n--- c) TRUNCATE privilege on all 11 tables ---');
  const tables = await runQuery(`
    SELECT n.nspname AS schema, c.relname AS table_name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'r'
      AND n.nspname IN ('public', 'staging')
    ORDER BY n.nspname, c.relname;
  `);
  console.log('Tables found:', tables.length);
  for (const t of tables) {
    const full = `"${t.schema}"."${t.table_name}"`;
    const connector = await runQuery(`SELECT has_table_privilege('step06_connector', $1, 'TRUNCATE')`, [full]);
    const owner = await runQuery(`SELECT has_table_privilege('neondb_owner', $1, 'TRUNCATE')`, [full]);
    console.log(`  ${full}: step06_connector=${connector[0].has_table_privilege}, neondb_owner=${owner[0].has_table_privilege}`);
  }

  // d) relrowsecurity and relforcerowsecurity on all 11 tables
  console.log('\n--- d) RLS flags on all 11 tables ---');
  for (const t of tables) {
    const full = `"${t.schema}"."${t.table_name}"`;
    const rls = await runQuery(`
      SELECT relrowsecurity, relforcerowsecurity
      FROM pg_class
      WHERE oid = $1::regclass
    `, [full]);
    console.log(`  ${full}: relrowsecurity=${rls[0]?.relrowsecurity}, relforcerowsecurity=${rls[0]?.relforcerowsecurity}`);
  }

  // e) Connector role flags and privileges per table
  console.log('\n--- e) Connector role flags and privileges ---');
  const connectorRole = await runQuery(`
    SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin
    FROM pg_roles
    WHERE rolname = 'step06_connector'
  `);
  console.log('step06_connector:', connectorRole[0] || 'NOT FOUND');

  const ownerRole = await runQuery(`
    SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin
    FROM pg_roles
    WHERE rolname = 'neondb_owner'
  `);
  console.log('neondb_owner:', ownerRole[0] || 'NOT FOUND');

  console.log('\nPrivileges per table for step06_connector:');
  for (const t of tables) {
    const full = `"${t.schema}"."${t.table_name}"`;
    const privs = await runQuery(`
      SELECT has_table_privilege('step06_connector', $1, 'SELECT') AS sel,
             has_table_privilege('step06_connector', $1, 'INSERT') AS ins,
             has_table_privilege('step06_connector', $1, 'UPDATE') AS upd,
             has_table_privilege('step06_connector', $1, 'DELETE') AS del,
             has_table_privilege('step06_connector', $1, 'TRUNCATE') AS tru,
             has_table_privilege('step06_connector', $1, 'REFERENCES') AS ref,
             has_table_privilege('step06_connector', $1, 'TRIGGER') AS trig
    `, [full]);
    const p = privs[0];
    console.log(`  ${full}: SELECT=${p.sel}, INSERT=${p.ins}, UPDATE=${p.upd}, DELETE=${p.del}, TRUNCATE=${p.tru}, REFERENCES=${p.ref}, TRIGGER=${p.trig}`);
  }

  console.log('\n=== DB Checks Complete ===');
}

main().catch(e => { console.error(e); process.exit(1); });