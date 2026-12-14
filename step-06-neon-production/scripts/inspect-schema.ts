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

const TABLES = [
  'public.categories',
  'public.customers',
  'public.products',
  'public.orders',
  'public.order_items',
  'staging.flat_sales',
  'staging.orders_1nf',
  'staging.orders_2nf',
  'staging.order_items_1nf',
  'staging.order_items_2nf',
  'staging.products_2nf'
];

async function main() {
  const client = new Client({ connectionString: ownerUrl });
  await client.connect();

  for (const table of TABLES) {
    const [schema, name] = table.split('.');
    const cols = await client.query(`
      SELECT column_name, data_type, is_nullable, column_default
      FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = $2
      ORDER BY ordinal_position;
    `, [schema, name]);
    console.log(`\n=== ${table} ===`);
    console.log(cols.rows.map(r => `${r.column_name} (${r.data_type}, nullable=${r.is_nullable})`).join(', '));

    // Also check org_id counts
    try {
      const orgCounts = await client.query(`
        SELECT org_id, count(*) as cnt
        FROM ${table}
        GROUP BY org_id
      `);
      console.log('  org_id counts:', orgCounts.rows.map(r => `${r.org_id}: ${r.cnt}`).join(', '));
    } catch (e: any) {
      console.log('  org_id query failed:', e.message);
    }
  }

  await client.end();
}

main().catch(e => { console.error(e); process.exit(1); });
