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

async function main() {
  const client = new Client({ connectionString: ownerUrl });
  await client.connect();

  const userRes = await client.query('SELECT current_user');
  console.log('current_user:', userRes.rows[0].current_user);

  const res = await client.query(`
    SELECT table_schema, table_name
    FROM information_schema.tables
    WHERE table_schema IN ('public', 'staging')
    ORDER BY 1, 2;
  `);

  console.log('TABLES:');
  for (const row of res.rows) {
    console.log(`${row.table_schema}.${row.table_name}`);
  }

  await client.end();
}

main().catch(e => { console.error(e); process.exit(1); });
