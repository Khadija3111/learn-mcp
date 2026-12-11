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

  // Check: what's the actual condition for ORD-00094?
  console.log('=== Check cursor condition for ORD-00094 ===');
  const cursor = { order_date: '2024-11-21', order_id: 'ORD-00109' };
  const target = { order_id: 'ORD-00094', order_date: '2024-11-21T19:00:00.000Z' };

  const check = await client.query(`
    SELECT
      o.order_id,
      o.order_date,
      o.order_date::date as order_date_date,
      (o.order_date < $1::date) as cond1,
      (o.order_date = $1::date) as cond2,
      (o.order_id < $2) as cond3,
      (o.order_date < $1::date OR (o.order_date = $1::date AND o.order_id < $2)) as full_cond
    FROM public.orders o
    WHERE o.org_id = 'demo' AND o.order_id = 'ORD-00094'
  `, [cursor.order_date, cursor.order_id]);
  console.log('ORD-00094 cursor check:', check.rows[0]);

  // Now check ORD-00109 (the cursor itself)
  const check109 = await client.query(`
    SELECT
      o.order_id,
      o.order_date,
      o.order_date::date as order_date_date,
      (o.order_date < $1::date) as cond1,
      (o.order_date = $1::date) as cond2,
      (o.order_id < $2) as cond3,
      (o.order_date < $1::date OR (o.order_date = $1::date AND o.order_id < $2)) as full_cond
    FROM public.orders o
    WHERE o.org_id = 'demo' AND o.order_id = 'ORD-00109'
  `, [cursor.order_date, cursor.order_id]);
  console.log('ORD-00109 cursor check:', check109.rows[0]);

  // What about the join with customers?
  console.log('\n=== With customer join ===');
  const withCust = await client.query(`
    SELECT o.order_id, c.name
    FROM public.orders o
    JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    WHERE o.org_id = 'demo'
      AND o.order_id = 'ORD-00094'
  `);
  console.log('ORD-00094 with customer join:', withCust.rows);

  // Check if the LEFT JOIN to order_items affects the row count for ORD-00094
  console.log('\n=== Check LEFT JOIN effect on ORD-00094 ===');
  const leftJoin = await client.query(`
    SELECT o.order_id, oi.product_id
    FROM public.orders o
    LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE o.org_id = 'demo' AND o.order_id = 'ORD-00094'
  `);
  console.log('ORD-00094 order_items:', leftJoin.rows);

  // Check the full query
  console.log('\n=== Full query for page 2 ===');
  const page2 = await client.query(`
    SELECT o.order_id, o.order_date, c.name, c.email, COUNT(oi.product_id) as item_count
    FROM public.orders o
    JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE o.org_id = $1
      AND (o.order_date < $2::date OR (o.order_date = $2::date AND o.order_id < $3))
    GROUP BY o.order_id, o.order_date, o.customer_id, c.name, c.email
    ORDER BY o.order_date DESC, o.order_id DESC
    LIMIT 21
  `, ['demo', cursor.order_date, cursor.order_id]);
  console.log('Page 2 total rows:', page2.rows.length);
  const has94 = page2.rows.some(r => r.order_id === 'ORD-00094');
  console.log('Has ORD-00094:', has94);

  await client.query('COMMIT');
  await client.end();
}

main().catch(e => console.error(e.message));