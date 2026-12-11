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

  // Check order_date format
  const dates = await client.query("SELECT order_id, order_date, order_date::text FROM public.orders WHERE org_id = 'demo' ORDER BY order_date DESC, order_id DESC LIMIT 5");
  console.log('order_date format:', dates.rows);

  // Test the cursor comparison logic
  const cursor = 'eyJvcmRlcl9kYXRlIjoiMjAyNC0xMS0yMSIsIm9yZGVyX2lkIjoiT1JELTAwMTA5In0=';
  const decoded = JSON.parse(Buffer.from(cursor, 'base64').toString());
  console.log('Decoded cursor:', decoded);

  // Test the WHERE clause
  const test = await client.query(`
    SELECT o.order_id, o.order_date
    FROM public.orders o
    JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE o.org_id = 'demo'
      AND (o.order_date < $1::date OR (o.order_date = $1::date AND o.order_id < $2))
    ORDER BY o.order_date DESC, o.order_id DESC
    LIMIT 5
  `, [decoded.order_date, decoded.order_id]);
  console.log('Results after cursor:', test.rows);

  // Check if there are duplicate order_date values causing issues
  const dupes = await client.query(`
    SELECT order_date, COUNT(*)
    FROM public.orders
    WHERE org_id = 'demo'
    GROUP BY order_date
    HAVING COUNT(*) > 1
    ORDER BY order_date DESC
  `);
  console.log('Duplicate dates:', dupes.rows.length, 'dates');
  if (dupes.rows.length > 0) console.log(dupes.rows.slice(0, 5));

  await client.query('COMMIT');
  await client.end();
}

main().catch(e => console.error(e.message));