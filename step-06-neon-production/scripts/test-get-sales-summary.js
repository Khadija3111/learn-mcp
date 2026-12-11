const { Client } = require('pg');
const fs = require('fs');

async function testGetSalesSummary() {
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

  console.log('Host:', new URL(connectorUrl).hostname);

  const client = new Client({ connectionString: connectorUrl });
  await client.connect();

  async function forTenant(orgId, fn) {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  }

  const orgId = 'demo';

  console.log('\n========== TEST get_sales_summary ==========\n');

  // Test 1: groupBy month
  console.log('--- Test 1: groupBy=month ---');
  let result = await forTenant(orgId, async (c) => {
    const query = `
      SELECT TO_CHAR(o.order_date, 'YYYY-MM') AS month,
        ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2)::text AS total
      FROM public.orders o
      JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY TO_CHAR(o.order_date, 'YYYY-MM')
      ORDER BY month DESC
      LIMIT $2
    `;
    const r = await c.query(query, [orgId, 20]);
    return r.rows;
  });
  console.log('Rows:', result.length);
  if (result.length > 0) {
    console.log('First 3:', result.slice(0, 3));
  }

  // Test 2: groupBy product
  console.log('\n--- Test 2: groupBy=product ---');
  result = await forTenant(orgId, async (c) => {
    const query = `
      SELECT p.name AS product, ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2)::text AS total
      FROM public.order_items oi
      JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      WHERE o.org_id = $1
      GROUP BY p.name
      ORDER BY total DESC
      LIMIT $2
    `;
    const r = await c.query(query, [orgId, 20]);
    return r.rows;
  });
  console.log('Rows:', result.length);
  if (result.length > 0) {
    console.log('First 3:', result.slice(0, 3));
  }

  // Test 3: groupBy customer
  console.log('\n--- Test 3: groupBy=customer ---');
  result = await forTenant(orgId, async (c) => {
    const query = `
      SELECT c.name AS customer, c.email, ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2)::text AS total
      FROM public.order_items oi
      JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      WHERE o.org_id = $1
      GROUP BY c.name, c.email
      ORDER BY total DESC
      LIMIT $2
    `;
    const r = await c.query(query, [orgId, 20]);
    return r.rows;
  });
  console.log('Rows:', result.length);
  if (result.length > 0) {
    console.log('First 3:', result.slice(0, 3));
  }

  // Test 4: date range filter
  console.log('\n--- Test 4: groupBy=month with dateFrom=2024-06-01 dateTo=2024-08-31 ---');
  result = await forTenant(orgId, async (c) => {
    const query = `
      SELECT TO_CHAR(o.order_date, 'YYYY-MM') AS month,
        ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2)::text AS total
      FROM public.orders o
      JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1 AND o.order_date >= $2 AND o.order_date <= $3
      GROUP BY TO_CHAR(o.order_date, 'YYYY-MM')
      ORDER BY month DESC
      LIMIT $4
    `;
    const r = await c.query(query, [orgId, '2024-06-01', '2024-08-31', 20]);
    return r.rows;
  });
  console.log('Rows:', result.length);
  console.log('Data:', result);

  // Test 5: limit parameter
  console.log('\n--- Test 5: groupBy=product limit=5 ---');
  result = await forTenant(orgId, async (c) => {
    const query = `
      SELECT p.name AS product, ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2)::text AS total
      FROM public.order_items oi
      JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      WHERE o.org_id = $1
      GROUP BY p.name
      ORDER BY total DESC
      LIMIT $2
    `;
    const r = await c.query(query, [orgId, 5]);
    return r.rows;
  });
  console.log('Rows:', result.length);
  console.log('Data:', result);

  await client.end();
}

testGetSalesSummary().catch(e => console.error(e.message));