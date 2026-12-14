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

async function forTenant(orgId, fn) {
  const client = new Client({ connectionString: connectorUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch {}
    throw err;
  } finally {
    await client.end();
  }
}

const { getSalesSummary } = require('../dist/get-sales-summary');

async function test() {
  console.log('=== getSalesSummary error tests ===\n');

  // groupBy invalid
  try {
    const result = await forTenant('demo', async (c) => getSalesSummary(c, 'demo', 'invalid', undefined, undefined, 20));
    console.log('groupBy invalid result:', JSON.stringify(result, null, 2));
  } catch (err) {
    console.log('groupBy invalid error:', err.message);
  }

  // groupBy SQL injection
  try {
    const result = await forTenant('demo', async (c) => getSalesSummary(c, 'demo', 'month; DROP TABLE orders', undefined, undefined, 20));
    console.log('groupBy SQL injection result:', JSON.stringify(result, null, 2));
  } catch (err) {
    console.log('groupBy SQL injection error:', err.message);
  }
}

test().catch(e => console.error(e));