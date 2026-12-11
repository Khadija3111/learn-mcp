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

  // Simple query: just orders table, no joins
  console.log('=== Simple query (no joins) ===');
  const simple = await client.query(`
    SELECT o.order_id, o.order_date
    FROM public.orders o
    WHERE o.org_id = 'demo'
      AND (o.order_date < $1::date OR (o.order_date = $1::date AND o.order_id < $2))
    ORDER BY o.order_date DESC, o.order_id DESC
    LIMIT 21
  `, ['2024-11-21', 'ORD-00109']);
  console.log('Simple query results:', simple.rows.map(r => ({ id: r.order_id, date: r.order_date })));

  // With customer join only
  console.log('\n=== With customer join ===');
  const withCust = await client.query(`
    SELECT o.order_id, o.order_date, c.name
    FROM public.orders o
    JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    WHERE o.org_id = $1
      AND (o.order_date < $2::date OR (o.order_date = $2::date AND o.order_id < $3))
    ORDER BY o.order_date DESC, o.order_id DESC
    LIMIT 21
  `, ['demo', '2024-11-21', 'ORD-00109']);
  console.log('With customer join:', withCust.rows.map(r => ({ id: r.order_id, date: r.order_date })));

  // With LEFT JOIN order_items only
  console.log('\n=== With LEFT JOIN order_items ===');
  const withItems = await client.query(`
    SELECT o.order_id, o.order_date, oi.product_id
    FROM public.orders o
    LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE o.org_id = $1
      AND (o.order_date < $2::date OR (o.order_date = $2::date AND o.order_id < $3))
    ORDER BY o.order_date DESC, o.order_id DESC
    LIMIT 21
  `, ['demo', '2024-11-21', 'ORD-00109']);
  console.log('With LEFT JOIN:', withItems.rows.map(r => ({ id: r.order_id, date: r.order_date, item: r.product_id })));

  // With GROUP BY
  console.log('\n=== With GROUP BY ===');
  const grouped = await client.query(`
    SELECT o.order_id, o.order_date, COUNT(oi.product_id) as item_count
    FROM public.orders o
    LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE o.org_id = $1
      AND (o.order_date < $2::date OR (o.order_date = $2::date AND o.order_id < $3))
    GROUP BY o.order_id, o.order_date
    ORDER BY o.order_date DESC, o.order_id DESC
    LIMIT 21
  `, ['demo', '2024-11-21', 'ORD-00109']);
  console.log('With GROUP BY:', grouped.rows.map(r => ({ id: r.order_id, date: r.order_date, count: r.item_count })));

  await client.query('COMMIT');
  await client.end();
}

main().catch(e => console.error(e.message));