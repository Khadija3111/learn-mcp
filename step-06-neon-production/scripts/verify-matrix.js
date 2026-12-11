const { Client } = require('pg');

async function verifyMatrix() {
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
  const devConnector = `postgresql://step06_connector:${password}@ep-billowing-breeze-bedjgiz3.c-9.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require`;

  console.log('Host:', new URL(devConnector).hostname);

  const conn = new Client({ connectionString: devConnector });
  await conn.connect();

  const tables = [
    'public.categories','public.customers','public.products','public.orders','public.order_items',
    'staging.flat_sales','staging.orders_1nf','staging.order_items_1nf',
    'staging.orders_2nf','staging.order_items_2nf','staging.products_2nf'
  ];

  for (const orgId of ['matrix_org_a', 'matrix_org_b']) {
    console.log(`\n========== ${orgId} (dev) ==========`);
    await conn.query('BEGIN');
    await conn.query(`SELECT set_config('app.tenant_id', '${orgId}', true)`);
    const setting = await conn.query("SELECT current_setting('app.tenant_id', true)");
    console.log('current_setting:', setting.rows[0].current_setting);

    for (const t of tables) {
      const r = await conn.query(`SELECT COUNT(*) FROM ${t}`);
      console.log(`${t}: ${r.rows[0].count}`);
    }

    // Check markers
    const markers = await conn.query(
      "SELECT c.name, c.email, o.order_id, oi.unit_price FROM public.customers c LEFT JOIN public.orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id WHERE c.email IN ('a-only@test.com','b-only@test.com')"
    );
    console.log('Markers found:', markers.rows);

    await conn.query('COMMIT');
  }

  await conn.end();
}

verifyMatrix().catch(e => console.error(e.message));