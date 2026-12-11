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

  // Check: does the LEFT JOIN produce multiple rows per order?
  console.log('=== LEFT JOIN without GROUP BY ===');
  const leftJoin = await client.query(`
    SELECT o.order_id, o.order_date, c.name, oi.product_id
    FROM public.orders o
    JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE o.org_id = $1
      AND (o.order_date < $2::date OR (o.order_date = $2::date AND o.order_id < $3))
    ORDER BY o.order_date DESC, o.order_id DESC
    LIMIT 21
  `, ['demo', '2024-11-21', 'ORD-00109']);
  console.log('LEFT JOIN rows:', leftJoin.rows.length);
  const ord94Rows = leftJoin.rows.filter(r => r.order_id === 'ORD-00094');
  console.log('ORD-00094 rows in LEFT JOIN:', ord94Rows.length);
  if (ord94Rows.length > 0) {
    console.log('  First:', { order_id: ord94Rows[0].order_id, name: ord94Rows[0].name, product: ord94Rows[0].product_id });
  }

  // Now with GROUP BY
  console.log('\n=== With GROUP BY ===');
  const grouped = await client.query(`
    SELECT o.order_id, o.order_date, c.name, COUNT(oi.product_id) as item_count
    FROM public.orders o
    JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE o.org_id = $1
      AND (o.order_date < $2::date OR (o.order_date = $2::date AND o.order_id < $3))
    GROUP BY o.order_id, o.order_date, o.customer_id, c.name, c.email
    ORDER BY o.order_date DESC, o.order_id DESC
    LIMIT 21
  `, ['demo', '2024-11-21', 'ORD-00109']);
  console.log('GROUP BY rows:', grouped.rows.length);
  const ord94Grouped = grouped.rows.filter(r => r.order_id === 'ORD-00094');
  console.log('ORD-00094 in GROUP BY:', ord94Grouped.length);
  if (ord94Grouped.length > 0) console.log('  Found:', ord94Grouped[0]);

  // Check if customer join is filtering it out
  console.log('\n=== Check customer join for ORD-00094 ===');
  const checkCust = await client.query(`
    SELECT o.order_id, o.customer_id, c.customer_id as cust_id, c.name
    FROM public.orders o
    LEFT JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    WHERE o.org_id = 'demo' AND o.order_id = 'ORD-00094'
  `);
  console.log('Customer join for ORD-00094:', checkCust.rows);

  await client.query('COMMIT');
  await client.end();
}

main().catch(e => console.error(e.message));