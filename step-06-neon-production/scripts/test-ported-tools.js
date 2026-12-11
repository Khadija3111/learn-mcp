const { Client } = require('pg');
const fs = require('fs');

async function testTools() {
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

  console.log('\n========== TESTING PORTED TOOLS (via forTenant, org=demo) ==========\n');

  // Test describe_schema
  console.log('--- describe_schema ---');
  try {
    const info = await forTenant(orgId, async (c) => {
      const publicTables = await c.query(`
        SELECT c.table_name, c.column_name, c.data_type, c.is_nullable
        FROM information_schema.columns c
        WHERE c.table_schema = 'public'
        ORDER BY c.table_name, c.ordinal_position
      `);
      const publicKeys = await c.query(`
        SELECT tc.table_name, tc.constraint_type, kcu.column_name, tc.constraint_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON kcu.constraint_catalog = tc.constraint_catalog
         AND kcu.constraint_schema = tc.constraint_schema
         AND kcu.constraint_name = tc.constraint_name
        WHERE tc.table_schema = 'public'
        ORDER BY tc.table_name, tc.constraint_name
      `);
      const stagingTables = await c.query(`
        SELECT c.table_name, c.column_name, c.data_type, c.is_nullable
        FROM information_schema.columns c
        WHERE c.table_schema = 'staging'
        ORDER BY c.table_name, c.ordinal_position
      `);
      const stagingKeys = await c.query(`
        SELECT tc.table_name, tc.constraint_type, kcu.column_name, tc.constraint_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON kcu.constraint_catalog = tc.constraint_catalog
         AND kcu.constraint_schema = tc.constraint_schema
         AND kcu.constraint_name = tc.constraint_name
        WHERE tc.table_schema = 'staging'
        ORDER BY tc.table_name, tc.constraint_name
      `);
      return { public: { tables: publicTables.rows, keys: publicKeys.rows }, staging: { tables: stagingTables.rows, keys: stagingKeys.rows } };
    });
    console.log('public tables:', info.public.tables.length, 'rows');
    console.log('staging tables:', info.staging.tables.length, 'rows');
    console.log('First public table:', info.public.tables[0]);
  } catch (e) {
    console.log('ERROR:', e.message);
  }

  // Test all 10 answer_business_question sub-tools
  const bizTools = [
    { name: 'monthly_revenue', fn: async (c) => c.query(`
      SELECT TO_CHAR(o.order_date, 'YYYY-MM') AS month, SUM(oi.unit_price * oi.quantity)::text AS revenue
      FROM public.order_items oi
      JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      WHERE EXTRACT(YEAR FROM o.order_date) = $1 AND oi.org_id = $2
      GROUP BY TO_CHAR(o.order_date, 'YYYY-MM') ORDER BY month LIMIT $3
    `, [2024, orgId, 50]) },
    { name: 'top_products', fn: async (c) => c.query(`
      SELECT p.name::text AS product_name, SUM(oi.quantity)::text AS total_quantity
      FROM public.order_items oi
      JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      WHERE oi.org_id = $1 GROUP BY p.name ORDER BY SUM(oi.quantity) DESC LIMIT $2
    `, [orgId, 50]) },
    { name: 'best_customers', fn: async (c) => c.query(`
      SELECT c.name::text, c.email::text, COUNT(DISTINCT o.order_id)::text AS order_count
      FROM public.orders o
      JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      WHERE c.org_id = $1 GROUP BY c.name, c.email ORDER BY COUNT(DISTINCT o.order_id) DESC LIMIT $2
    `, [orgId, 50]) },
    { name: 'revenue_by_category', fn: async (c) => c.query(`
      SELECT c.name::text AS category, SUM(oi.unit_price * oi.quantity)::text AS revenue
      FROM public.order_items oi
      JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      JOIN public.categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE p.org_id = $1 GROUP BY c.name ORDER BY SUM(oi.unit_price * oi.quantity) DESC LIMIT $2
    `, [orgId, 50]) },
    { name: 'revenue_by_city', fn: async (c) => c.query(`
      SELECT c.city::text, SUM(oi.unit_price * oi.quantity)::text AS revenue
      FROM public.order_items oi
      JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      WHERE c.org_id = $1 GROUP BY c.city ORDER BY SUM(oi.unit_price * oi.quantity) DESC LIMIT $2
    `, [orgId, 50]) },
    { name: 'average_order_value', fn: async (c) => c.query(`
      SELECT AVG(sub.total)::text AS average_order_value FROM (
        SELECT SUM(oi.unit_price * oi.quantity) AS total FROM public.order_items oi
        JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
        WHERE o.org_id = $1 GROUP BY o.order_id
      ) sub
    `, [orgId]) },
    { name: 'orders_per_month', fn: async (c) => c.query(`
      SELECT TO_CHAR(order_date, 'YYYY-MM') AS month, COUNT(*)::text AS order_count
      FROM public.orders WHERE org_id = $1 GROUP BY TO_CHAR(order_date, 'YYYY-MM') ORDER BY month LIMIT $2
    `, [orgId, 50]) },
    { name: 'new_customers_per_month', fn: async (c) => c.query(`
      SELECT TO_CHAR(first_order, 'YYYY-MM') AS month, COUNT(*)::text AS new_customers FROM (
        SELECT customer_id, MIN(order_date) AS first_order FROM public.orders WHERE org_id = $1 GROUP BY customer_id
      ) first_orders GROUP BY TO_CHAR(first_order, 'YYYY-MM') ORDER BY month LIMIT $2
    `, [orgId, 50]) },
    { name: 'repeat_customers', fn: async (c) => c.query(`
      SELECT COUNT(*)::text AS repeat_customers FROM (
        SELECT customer_id FROM public.orders WHERE org_id = $1 GROUP BY customer_id HAVING COUNT(*) > 1
      ) rc
    `, [orgId]) },
    { name: 'price_paid_vs_list_price', fn: async (c) => c.query(`
      SELECT oi.product_id::text, p.list_price::text AS list_price, oi.unit_price::text AS price_paid, (oi.unit_price - p.list_price)::text AS difference
      FROM public.order_items oi JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      WHERE p.org_id = $1 LIMIT $2
    `, [orgId, 50]) },
  ];

  for (const tool of bizTools) {
    console.log(`\n--- ${tool.name} ---`);
    try {
      const r = await forTenant(orgId, tool.fn);
      console.log('Row count:', r.rows.length);
      if (r.rows.length > 0) console.log('First row:', r.rows[0]);
    } catch (e) {
      console.log('ERROR:', e.message);
    }
  }

  // Test 3 compare_designs sub-tools
  const compareTools = [
    { name: 'customer_cities', fn: async (c) => {
      const flat = await c.query(`
        SELECT customer_email::text, STRING_AGG(DISTINCT customer_city::text, ', ')::text AS cities
        FROM staging.flat_sales WHERE org_id = $1 GROUP BY customer_email
      `, [orgId]);
      const normalized = await c.query(`
        SELECT email::text, city::text AS city FROM public.customers WHERE org_id = $1
      `, [orgId]);
      return { flat: flat.rows, normalized: normalized.rows };
    }},
    { name: 'total_revenue', fn: async (c) => {
      const flat = await c.query(`SELECT SUM(unit_price * quantity)::text AS flat_revenue FROM staging.flat_sales WHERE org_id = $1`, [orgId]);
      const normalized = await c.query(`SELECT SUM(unit_price * quantity)::text AS normalized_revenue FROM public.order_items WHERE org_id = $1`, [orgId]);
      return { flat: flat.rows, normalized: normalized.rows };
    }},
    { name: 'product_name_variants', fn: async (c) => {
      const flat = await c.query(`
        SELECT product_name::text, COUNT(*)::text AS occurrences FROM staging.flat_sales WHERE org_id = $1 GROUP BY product_name HAVING COUNT(*) > 1
      `, [orgId]);
      const normalized = await c.query(`
        SELECT p.name::text AS product_name, COUNT(*)::text AS occurrences FROM public.order_items oi
        JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
        WHERE oi.org_id = $1 GROUP BY p.name HAVING COUNT(*) > 1
      `, [orgId]);
      return { flat: flat.rows, normalized: normalized.rows };
    }},
  ];

  for (const tool of compareTools) {
    console.log(`\n--- compare_designs: ${tool.name} ---`);
    try {
      const r = await forTenant(orgId, tool.fn);
      console.log('Flat rows:', r.flat.length);
      console.log('Normalized rows:', r.normalized.length);
      if (r.flat.length > 0) console.log('Flat first:', r.flat[0]);
      if (r.normalized.length > 0) console.log('Normalized first:', r.normalized[0]);
    } catch (e) {
      console.log('ERROR:', e.message);
    }
  }

  await client.end();
}

testTools().catch(e => console.error(e.message));