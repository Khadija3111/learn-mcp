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

async function main() {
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

  console.log('========== TEST get_sales_summary ==========\n');

  // Test 1: groupBy month
  console.log('--- a) group by month ---');
  let result = await forTenant(orgId, async (c) => {
    const query = `
      SELECT month, total::text AS total
      FROM (
        SELECT TO_CHAR(o.order_date, 'YYYY-MM') AS month,
          ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2) AS total
        FROM public.orders o
        JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1
        GROUP BY TO_CHAR(o.order_date, 'YYYY-MM')
      ) sub
      ORDER BY sub.total DESC, month DESC
      LIMIT $2
    `;
    const r = await c.query(query, [orgId, 20]);
    return { groupBy: 'month', data: r.rows };
  });
  console.log('Result:', JSON.stringify(result, null, 2));

  // Test 2: groupBy product
  console.log('\n--- b) group by product ---');
  result = await forTenant(orgId, async (c) => {
    const query = `
      SELECT product, total::text AS total
      FROM (
        SELECT p.name AS product,
          ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2) AS total
        FROM public.order_items oi
        JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
        JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
        WHERE o.org_id = $1
        GROUP BY p.name
      ) sub
      ORDER BY sub.total DESC, product DESC
      LIMIT $2
    `;
    const r = await c.query(query, [orgId, 20]);
    return { groupBy: 'product', data: r.rows };
  });
  console.log('Result:', JSON.stringify(result, null, 2));

  // Test 3: groupBy customer
  console.log('\n--- c) group by customer ---');
  result = await forTenant(orgId, async (c) => {
    const query = `
      SELECT customer, total::text AS total
      FROM (
        SELECT c.name AS customer, c.email,
          ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2) AS total
        FROM public.order_items oi
        JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
        JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
        WHERE o.org_id = $1
        GROUP BY c.name, c.email
      ) sub
      ORDER BY sub.total DESC, customer DESC
      LIMIT $2
    `;
    const r = await c.query(query, [orgId, 20]);
    return { groupBy: 'customer', data: r.rows };
  });
  console.log('Result:', JSON.stringify(result, null, 2));

  // Test 4: groupBy month with date filter
  console.log('\n--- d) group by month with dateFrom 2024-06-01 dateTo 2024-06-30 ---');
  result = await forTenant(orgId, async (c) => {
    const query = `
      SELECT month, total::text AS total
      FROM (
        SELECT TO_CHAR(o.order_date, 'YYYY-MM') AS month,
          ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2) AS total
        FROM public.orders o
        JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1 AND o.order_date >= $2 AND o.order_date <= $3
        GROUP BY TO_CHAR(o.order_date, 'YYYY-MM')
      ) sub
      ORDER BY sub.total DESC, month DESC
      LIMIT $4
    `;
    const r = await c.query(query, [orgId, '2024-06-01', '2024-06-30', 20]);
    return { groupBy: 'month', data: r.rows };
  });
  console.log('Result:', JSON.stringify(result, null, 2));

  // Test 5: groupBy product limit 3
  console.log('\n--- e) group by product limit 3 ---');
  result = await forTenant(orgId, async (c) => {
    const query = `
      SELECT product, total::text AS total
      FROM (
        SELECT p.name AS product,
          ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2) AS total
        FROM public.order_items oi
        JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
        JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
        WHERE o.org_id = $1
        GROUP BY p.name
      ) sub
      ORDER BY sub.total DESC, product DESC
      LIMIT $2
    `;
    const r = await c.query(query, [orgId, 3]);
    return { groupBy: 'product', data: r.rows };
  });
  console.log('Result:', JSON.stringify(result, null, 2));

  // Test 6: groupBy customer limit 3
  console.log('\n--- f) group by customer limit 3 ---');
  result = await forTenant(orgId, async (c) => {
    const query = `
      SELECT customer, total::text AS total
      FROM (
        SELECT c.name AS customer, c.email,
          ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2) AS total
        FROM public.order_items oi
        JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
        JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
        WHERE o.org_id = $1
        GROUP BY c.name, c.email
      ) sub
      ORDER BY sub.total DESC, customer DESC
      LIMIT $2
    `;
    const r = await c.query(query, [orgId, 3]);
    return { groupBy: 'customer', data: r.rows };
  });
  console.log('Result:', JSON.stringify(result, null, 2));

  await client.end();
}

main().catch(e => { console.error(e); process.exit(1); });