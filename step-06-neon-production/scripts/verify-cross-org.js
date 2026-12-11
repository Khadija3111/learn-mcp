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

async function checkCrossOrg() {
  const conn = new Client({ connectionString: connectorUrl });
  await conn.connect();
  await conn.query('BEGIN');
  await conn.query("SELECT set_config('app.tenant_id', 'matrix_org_a', true)");

  // As matrix_org_a, try to see B's marker
  const r = await conn.query("SELECT name, email FROM public.customers WHERE email = 'b-only@test.com'");
  console.log('As matrix_org_a, B marker visible:', r.rows.length > 0 ? 'YES (LEAK!)' : 'NO (isolated)');

  // As matrix_org_a, see own marker
  const r2 = await conn.query("SELECT name, email FROM public.customers WHERE email = 'a-only@test.com'");
  console.log('As matrix_org_a, A marker visible:', r2.rows.length > 0 ? 'YES' : 'NO');

  // Check orders
  const r3 = await conn.query("SELECT order_id FROM public.orders WHERE order_id = 'B-ORD-1'");
  console.log('As matrix_org_a, B-ORD-1 visible:', r3.rows.length > 0 ? 'YES (LEAK!)' : 'NO (isolated)');

  await conn.query('COMMIT');
  await conn.end();
}

checkCrossOrg().catch(e => console.error(e.message));