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

  const cursor = { order_date: '2024-11-21', order_id: 'ORD-00109' };

  // Check without GROUP BY
  const r = await client.query(`
    SELECT o.order_id, c.name
    FROM public.orders o
    JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE o.org_id = $1
      AND (o.order_date < $2::date OR (o.order_date = $2::date AND o.order_id < $3))
    ORDER BY o.order_date DESC, o.order_id DESC
    LIMIT 21
  `, ['demo', cursor.order_date, cursor.order_id]);

  console.log('No GROUP BY - Rows:', r.rows.length);
  const has94 = r.rows.some(x => x.order_id === 'ORD-00094');
  console.log('Has ORD-00094:', has94);
  if (has94) {
    const idx = r.rows.findIndex(x => x.order_id === 'ORD-00094');
    console.log('ORD-00094 found at position:', idx);
  } else {
    console.log('ORD-00094 NOT FOUND in results');
    // Print all rows
    r.rows.forEach((row, i) => console.log(i, row.order_id));
  }

  await client.query('COMMIT');
  await client.end();
}

main().catch(e => console.error(e.message));