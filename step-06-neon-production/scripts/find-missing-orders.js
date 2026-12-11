const { Client } = require('pg');
const fs = require('fs');

const devVars = fs.readFileSync('.dev.vars', 'utf8');
const lines = devVars.trim().split('\n').filter(l => l.includes('=') && !l.startsWith('#'));
const vars = {};
for (const line of lines) {
  const [key, ...rest] = line.split('=');
  const val = rest.join('=').trim();
  vars[key.trim()] = val.replace(/^['"]|['"]$/g, '');
}
const password = vars['PASSWORD'];
const connectorUrl = `postgresql://step06_connector:${password}@ep-billowing-breeze-bedjgiz3.c-9.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require`;

const client = new Client({ connectionString: connectorUrl });

async function main() {
  await client.connect();
  await client.query('BEGIN');
  await client.query("SELECT set_config('app.tenant_id', 'demo', true)");

  // Get all order_ids from orders
  const all = await client.query("SELECT order_id FROM public.orders WHERE org_id = 'demo' ORDER BY order_id");
  console.log('Total orders in table:', all.rows.length);

  // Get order_ids that have items
  const withItems = await client.query(`
    SELECT DISTINCT o.order_id
    FROM public.orders o
    JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE o.org_id = 'demo'
  `);
  console.log('Orders with items:', withItems.rows.length);

  // Find missing
  const allIds = new Set(all.rows.map(r => r.order_id));
  const withItemsIds = new Set(withItems.rows.map(r => r.order_id));
  const missing = [...allIds].filter(id => !withItemsIds.has(id));
  console.log('MISSING (no items):', missing.join(', '));

  await client.query('COMMIT');
  await client.end();
}

main().catch(e => console.error(e.message));