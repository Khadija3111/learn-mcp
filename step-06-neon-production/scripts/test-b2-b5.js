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
const dbUrl = vars['DATABASE_URL'];
if (!dbUrl) {
  console.error('DATABASE_URL not found in .dev.vars');
  process.exit(1);
}
const dbUrlParsed = new URL(dbUrl);
const hostname = dbUrlParsed.hostname;
const connectorUrl = `postgresql://step06_connector:${password}@${hostname}/neondb?sslmode=require&channel_binding=require`;

const ownerUrl = vars['MIGRATE_DATABASE_URL'];
if (!ownerUrl) {
  console.error('MIGRATE_DATABASE_URL not found in .dev.vars');
  process.exit(1);
}

async function withTenant(orgId, fn) {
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

// Helper query function
async function runQuery(client, orgId, groupBy, dateFrom, dateTo, limit) {
  let where = "WHERE o.org_id = $1";
  const params = [orgId];
  let paramIndex = 2;

  if (dateFrom) {
    where += ` AND o.order_date >= $${paramIndex++}`;
    params.push(dateFrom);
  }
  if (dateTo) {
    where += ` AND o.order_date <= $${paramIndex++}`;
    params.push(dateTo);
  }

  let query;
  if (groupBy === 'month') {
    query = `
      SELECT month, total::text AS total
      FROM (
        SELECT TO_CHAR(o.order_date, 'YYYY-MM') AS month,
          ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2) AS total
        FROM public.orders o
        JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        ${where}
        GROUP BY TO_CHAR(o.order_date, 'YYYY-MM')
      ) sub
      ORDER BY sub.total DESC, month DESC
      LIMIT $${paramIndex}
    `;
  } else if (groupBy === 'product') {
    query = `
      SELECT product, total::text AS total
      FROM (
        SELECT p.name AS product,
          ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2) AS total
        FROM public.order_items oi
        JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
        JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
        ${where}
        GROUP BY p.name
      ) sub
      ORDER BY sub.total DESC, product DESC
      LIMIT $${paramIndex}
    `;
  } else { // customer
    query = `
      SELECT customer, total::text AS total
      FROM (
        SELECT c.name AS customer, c.email,
          ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2) AS total
        FROM public.order_items oi
        JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
        JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
        ${where}
        GROUP BY c.name, c.email
      ) sub
      ORDER BY sub.total DESC, customer DESC
      LIMIT $${paramIndex}
    `;
  }

  params.push(limit);
  const result = await client.query(query, params);
  return { groupBy, data: result.rows };
}

async function run() {
  console.log('=== B2: get_sales_summary for org demo ===\n');

  // a) by month
  console.log('--- a) group by month ---');
  const a = await withTenant('demo', c => runQuery(c, 'demo', 'month', undefined, undefined, 20));
  console.log('Result:', JSON.stringify(a, null, 2));

  // b) by product
  console.log('\n--- b) group by product ---');
  const b = await withTenant('demo', c => runQuery(c, 'demo', 'product', undefined, undefined, 20));
  console.log('Result:', JSON.stringify(b, null, 2));

  // c) by customer
  console.log('\n--- c) group by customer ---');
  const c = await withTenant('demo', c => runQuery(c, 'demo', 'customer', undefined, undefined, 20));
  console.log('Result:', JSON.stringify(c, null, 2));

  // d) by month with date filter
  console.log('\n--- d) group by month with dateFrom 2024-06-01 dateTo 2024-06-30 ---');
  const d = await withTenant('demo', c => runQuery(c, 'demo', 'month', '2024-06-01', '2024-06-30', 20));
  console.log('Result:', JSON.stringify(d, null, 2));

  // e) by product limit 3
  console.log('\n--- e) group by product limit 3 ---');
  const e = await withTenant('demo', c => runQuery(c, 'demo', 'product', undefined, undefined, 3));
  console.log('Result:', JSON.stringify(e, null, 2));

  // f) by customer limit 3
  console.log('\n--- f) group by customer limit 3 ---');
  const f = await withTenant('demo', c => runQuery(c, 'demo', 'customer', undefined, undefined, 3));
  console.log('Result:', JSON.stringify(f, null, 2));

  console.log('\n=== B3: Prove numbers ===\n');

  // Raw total for demo
  const rawTotal = await withTenant('demo', async (c) => {
    const r = await c.query('SELECT SUM(unit_price * quantity) FROM public.order_items WHERE org_id = $1', ['demo']);
    return parseFloat(r.rows[0].sum);
  });
  console.log('Raw SUM(unit_price * quantity) for demo:', rawTotal);

  // Sum of totals for a), b), c)
  const sumA = a.data.reduce((acc, row) => acc + parseFloat(row.total), 0);
  const sumB = b.data.reduce((acc, row) => acc + parseFloat(row.total), 0);
  const sumC = c.data.reduce((acc, row) => acc + parseFloat(row.total), 0);
  console.log('Sum of a) month totals:', sumA.toFixed(2), '- Match:', Math.abs(sumA - rawTotal) < 0.01);
  console.log('Sum of b) product totals:', sumB.toFixed(2), '- Match:', Math.abs(sumB - rawTotal) < 0.01);
  console.log('Sum of c) customer totals:', sumC.toFixed(2), '- Match:', Math.abs(sumC - rawTotal) < 0.01);

  // Raw June 2024 total
  const rawJune = await withTenant('demo', async (c) => {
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

  // e) top 3 products
  console.log('\n--- e) top 3 products by total DESC ---');
  e.data.forEach((row, i) => console.log(`  ${i+1}. ${row.product}: ${row.total}`));

  // f) top 3 customers
  console.log('\n--- f) top 3 customers by total DESC ---');
  f.data.forEach((row, i) => console.log(`  ${i+1}. ${row.customer}: ${row.total}`));

  console.log('\n=== B4: matrix_org_a and matrix_org_b ===\n');

  // matrix_org_a
  console.log('--- matrix_org_a group by month ---');
  const aResult = await withTenant('matrix_org_a', c => runQuery(c, 'matrix_org_a', 'month', undefined, undefined, 20));
  console.log('Result:', JSON.stringify(aResult, null, 2));

  // matrix_org_b
  console.log('\n--- matrix_org_b group by month ---');
  const bResult = await withTenant('matrix_org_b', c => runQuery(c, 'matrix_org_b', 'month', undefined, undefined, 20));
  console.log('Result:', JSON.stringify(bResult, null, 2));

  // Order counts
  const ownerClient = new Client({ connectionString: ownerUrl });
  await ownerClient.connect();
  await ownerClient.query('BEGIN');
  const aCount = await ownerClient.query('SELECT COUNT(*) FROM public.orders WHERE org_id = $1', ['matrix_org_a']);
  const bCount = await ownerClient.query('SELECT COUNT(*) FROM public.orders WHERE org_id = $1', ['matrix_org_b']);
  await ownerClient.query('COMMIT');
  await ownerClient.end();
  console.log('\nmatrix_org_a order count:', aCount.rows[0].count);
  console.log('matrix_org_b order count:', bCount.rows[0].count);

  console.log('\n=== B5: Error handling ===\n');

  // Bad groupBy
  console.log('--- Bad groupBy ---');
  try {
    const badGroup = await withTenant('demo', async (c) => {
      const query = `
        SELECT 'error' AS product, 0::text AS total
        FROM public.order_items oi
        JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
        WHERE o.org_id = $1
        GROUP BY 'error'
        LIMIT $2
      `;
      const r = await c.query(query, ['demo', 20]);
      return { groupBy: 'invalid', data: r.rows };
    });
    console.log('Result:', JSON.stringify(badGroup, null, 2));
  } catch (err) {
    console.log('User-facing error:', err.message);
  }

  // Bad date string
  console.log('\n--- Bad date string ---');
  try {
    const badDate = await withTenant('demo', async (c) => {
      const query = `
        SELECT month, total::text AS total
        FROM (
          SELECT TO_CHAR(o.order_date, 'YYYY-MM') AS month,
            ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2) AS total
          FROM public.orders o
          JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = $1 AND o.order_date >= $2
          GROUP BY TO_CHAR(o.order_date, 'YYYY-MM')
        ) sub
        ORDER BY sub.total DESC, month DESC
        LIMIT $3
      `;
      const r = await c.query(query, ['demo', 'not-a-date', 20]);
      return { groupBy: 'month', data: r.rows };
    });
    console.log('Result:', JSON.stringify(badDate, null, 2));
  } catch (err) {
    console.log('User-facing error:', err.message);
  }
}

run().catch(e => { console.error(e); process.exit(1); });