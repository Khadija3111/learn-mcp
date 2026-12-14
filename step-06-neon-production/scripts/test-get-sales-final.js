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
  console.log('=== getSalesSummary Tests ===\n');

  // a) group by month with limit 3 - should be newest months first
  const a = await forTenant('demo', async (c) => getSalesSummary(c, 'demo', 'month', undefined, undefined, 3));
  console.log('a) month limit 3:', JSON.stringify(a, null, 2));

  // b) group by product
  const b = await forTenant('demo', async (c) => getSalesSummary(c, 'demo', 'product', undefined, undefined, 20));
  console.log('\nb) product:', JSON.stringify(b, null, 2));

  // c) group by customer
  const c = await forTenant('demo', async (c) => getSalesSummary(c, 'demo', 'customer', undefined, undefined, 20));
  console.log('\nc) customer:', JSON.stringify(c, null, 2));

  // d) group by month with date filter
  const d = await forTenant('demo', async (c) => getSalesSummary(c, 'demo', 'month', '2024-06-01', '2024-06-30', 20));
  console.log('\nd) month June 2024:', JSON.stringify(d, null, 2));

  // B3: Prove numbers
  console.log('\n=== B3: Prove numbers ===');

  const rawTotal = await forTenant('demo', async (c) => {
    const r = await c.query('SELECT SUM(unit_price * quantity) FROM public.order_items WHERE org_id = $1', ['demo']);
    return parseFloat(r.rows[0].sum);
  });
  console.log('Raw SUM for demo:', rawTotal);

  const sumA = a.data.reduce((acc, row) => acc + parseFloat(row.total), 0);
  const sumB = b.data.reduce((acc, row) => acc + parseFloat(row.total), 0);
  const sumC = c.data.reduce((acc, row) => acc + parseFloat(row.total), 0);
  console.log('Sum of a) month totals:', sumA.toFixed(2), '- Match:', Math.abs(sumA - rawTotal) < 0.01);
  console.log('Sum of b) product totals:', sumB.toFixed(2), '- Match:', Math.abs(sumB - rawTotal) < 0.01);
  console.log('Sum of c) customer totals:', sumC.toFixed(2), '- Match:', Math.abs(sumC - rawTotal) < 0.01);

  const rawJune = await forTenant('demo', async (c) => {
    const r = await c.query(`
      SELECT SUM(oi.unit_price * oi.quantity)
      FROM public.order_items oi
      JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      WHERE o.org_id = $1 AND o.order_date >= $2 AND o.order_date <= $3
    `, ['demo', '2024-06-01', '2024-06-30']);
    return parseFloat(r.rows[0].sum);
  });
  const sumD = d.data.reduce((acc, row) => acc + parseFloat(row.total), 0);
  console.log('Raw June 2024 total:', rawJune.toFixed(2));
  console.log('Sum of d) June totals:', sumD.toFixed(2), '- Match:', Math.abs(sumD - rawJune) < 0.01);

  // Test error cases
  console.log('\n=== Error handling ===');
  try {
    await forTenant('demo', async (c) => getSalesSummary(c, 'demo', 'invalid', undefined, undefined, 20));
  } catch (err) {
    console.log('groupBy invalid error:', err.message);
  }

  try {
    await forTenant('demo', async (c) => getSalesSummary(c, 'demo', 'month', 'not-a-date', undefined, 20));
  } catch (err) {
    console.log('dateFrom not-a-date error:', err.message);
  }

  try {
    await forTenant('demo', async (c) => getSalesSummary(c, 'demo', 'month', '2024-02-31', undefined, 20));
  } catch (err) {
    console.log('dateFrom 2024-02-31 error:', err.message);
  }

  try {
    await forTenant('demo', async (c) => getSalesSummary(c, 'demo', 'month', '2024-07-01', '2024-06-01', 20));
  } catch (err) {
    console.log('dateFrom > dateTo error:', err.message);
  }
}

test().catch(e => console.error(e));