import { Client } from 'pg';
import fs from 'fs';

const devVars = fs.readFileSync('.dev.vars', 'utf8');
const migrateStr = devVars.match(/MIGRATE_DATABASE_URL=(.+)/)[1].trim();

const client = new Client({ connectionString: migrateStr });
await client.connect();

try {
  // List databases
  const dbRes = await client.query('SELECT datname FROM pg_database');
  console.log('Databases:', dbRes.rows.map(r => r.datname));

  // List roles
  const rolesRes = await client.query('SELECT rolname FROM pg_roles');
  console.log('Roles:', rolesRes.rows.map(r => r.rolname));
} catch (e) {
  console.error('Query error:', e.message);
} finally {
  await client.end();
}