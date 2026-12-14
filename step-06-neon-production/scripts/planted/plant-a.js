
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
const hostname = 'ep-billowing-breeze-bedjgiz3-pooler.c-9.us-east-2.aws.neon.tech';
const connectorUrl = `postgresql://step06_connector:${password}@${hostname}/neondb?sslmode=require&channel_binding=require`;

async function main() {
  const client = new Client({ connectionString: connectorUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    // NO set_config('app.tenant_id') - querying without org filter
    const res = await client.query('SELECT COUNT(*) as cnt FROM public.orders');
    const count = parseInt(res.rows[0].cnt);
    console.log('public.orders count (NO tenant filter): ' + count);
    // As step06_connector without tenant filter, should see different count than with tenant
    // Owner with proper tenant sees 664 rows. The bug is returning 0 instead of 664.
    if (count === 0) {
      console.log('FAIL: Query without org_id filter returned 0 rows instead of expected data - Pass 2 should catch this');
      process.exit(1);
    } else {
      console.log('PASS: Query without org_id filter returned rows (unexpected - RLS not enforced?)');
      process.exit(0);
    }
  } catch (e) {
    console.error('Error:', e.message);
    process.exit(1);
  } finally {
    await client.end();
  }
}
main();
