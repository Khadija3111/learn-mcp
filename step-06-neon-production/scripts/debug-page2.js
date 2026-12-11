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

  // Check all Nov 21 orders
  const nov21 = await client.query(`
    SELECT o.order_id, o.order_date, c.name
    FROM public.orders o
    JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    WHERE o.org_id = 'demo' AND o.order_date = '2024-11-21'
    ORDER BY o.order_id
  `);
  console.log('All Nov 21 orders:', nov21.rows);

  // Check ORD-00094 specifically
  const ord94 = await client.query(`
    SELECT o.order_id, o.order_date, c.name, c.email
    FROM public.orders o
    JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    WHERE o.org_id = 'demo' AND o.order_id = 'ORD-00094'
  `);
  console.log('ORD-00094:', ord94.rows[0]);

  // Check if it has order_items
  const items94 = await client.query(`
    SELECT * FROM public.order_items WHERE org_id = 'demo' AND order_id = 'ORD-00094'
  `);
  console.log('ORD-00094 items:', items94.rows.length);

  // Now simulate page 2 query
  const cursor = { order_date: '2024-11-21', order_id: 'ORD-00109' };
  const page2 = await client.query(`
    SELECT o.order_id, o.order_date, c.name, c.email
    FROM public.orders o
    JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE o.org_id = $1
      AND (o.order_date < $2::date OR (o.order_date = $2::date AND o.order_id < $3))
    GROUP BY o.order_id, o.order_date, o.customer_id, c.name, c.email
    ORDER BY o.order_date DESC, o.order_id DESC
    LIMIT 21
  `, ['demo', cursor.order_date, cursor.order_id]);
  console.log('Page 2 results (first 10):', page2.rows.slice(0,10).map(r => r.order_id));
  console.log('Page 2 has ORD-00094:', page2.rows.some(r => r.order_id === 'ORD-00094'));

  await client.query('COMMIT');
  await client.end();
}

main().catch(e => console.error(e.message));