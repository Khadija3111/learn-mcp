const { Pool } = require('pg');

const pool = new Pool({ connectionString: process.env.MIGRATE_DATABASE_URL });
const orgId = 'demo';

async function run(query, params, label) {
  const r = await pool.query(query, params);
  console.log('=== ' + label + ' ===');
  console.log('Rows: ' + r.rowCount);
  if (r.rows.length > 0) {
    console.log(JSON.stringify(r.rows.slice(0, 5), null, 2));
  } else {
    console.log('(empty)');
  }
  console.log('');
  return r.rows;
}

async function main() {
  // describe_schema equivalent - tables
  await run(
    "SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema IN ('public', 'staging') ORDER BY table_schema, table_name, ordinal_position",
    [],
    'describe_schema - tables'
  );

  // describe_schema - constraints
  await run(
    "SELECT tc.table_name, tc.constraint_type, kcu.column_name, tc.constraint_name FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema WHERE tc.table_schema IN ('public', 'staging') ORDER BY tc.table_schema, tc.table_name, tc.constraint_name",
    [],
    'describe_schema - constraints'
  );

  // monthly_revenue
  const monthly = await run(
    "SELECT TO_CHAR(order_date, 'YYYY-MM') AS month, SUM(unit_price::float8 * quantity::float8)::text AS revenue FROM public.order_items JOIN public.orders ON public.orders.org_id = public.order_items.org_id AND public.orders.order_id = public.order_items.order_id WHERE EXTRACT(YEAR FROM order_date) = $1 AND public.order_items.org_id = $2 GROUP BY TO_CHAR(order_date, 'YYYY-MM') ORDER BY month LIMIT $3;",
    [2024, orgId, 50],
    'monthly_revenue'
  );

  const totalRev = monthly.reduce((s, r) => s + parseFloat(r.revenue), 0);
  console.log('Total monthly revenue:', totalRev.toFixed(2), '(expected 32671.93)');

  // orders_per_month
  const om = await run(
    "SELECT TO_CHAR(order_date, 'YYYY-MM') AS month, COUNT(*)::text AS order_count FROM public.orders WHERE org_id = $1 GROUP BY TO_CHAR(order_date, 'YYYY-MM') ORDER BY month LIMIT $2;",
    [orgId, 50],
    'orders_per_month'
  );
  const totalOrders = om.reduce((s, r) => s + parseInt(r.order_count), 0);
  console.log('Total orders:', totalOrders, '(expected 200)');

  // top_products
  await run(
    "SELECT p.name::text AS product_name, SUM(oi.quantity)::text AS total_quantity FROM public.order_items oi JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id WHERE oi.org_id = $1 GROUP BY p.name ORDER BY total_quantity DESC LIMIT $2;",
    [orgId, 50],
    'top_products'
  );

  // best_customers
  await run(
    "SELECT c.name::text, c.email::text, COUNT(DISTINCT o.order_id)::text AS order_count FROM public.orders o JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id WHERE c.org_id = $1 GROUP BY c.name, c.email ORDER BY order_count DESC LIMIT $2;",
    [orgId, 50],
    'best_customers'
  );

  // revenue_by_category
  await run(
    "SELECT c.name::text AS category, SUM(oi.unit_price * oi.quantity)::text AS revenue FROM public.order_items oi JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id JOIN public.categories c ON c.org_id = p.org_id AND c.category_id = p.category_id WHERE p.org_id = $1 GROUP BY c.name ORDER BY SUM(oi.unit_price * oi.quantity) DESC LIMIT $2;",
    [orgId, 50],
    'revenue_by_category'
  );

  // revenue_by_city
  await run(
    "SELECT c.city::text, SUM(oi.unit_price::float8 * oi.quantity::float8)::text AS revenue FROM public.order_items oi JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id WHERE c.org_id = $1 GROUP BY c.city ORDER BY revenue DESC LIMIT $2;",
    [orgId, 50],
    'revenue_by_city'
  );

  // average_order_value
  await run(
    "SELECT AVG(sub.total)::text AS average_order_value FROM ( SELECT SUM(oi.unit_price * oi.quantity) AS total FROM public.order_items oi JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id WHERE o.org_id = $1 GROUP BY o.order_id ) sub;",
    [orgId],
    'average_order_value'
  );

  // new_customers_per_month
  await run(
    "SELECT TO_CHAR(first_order, 'YYYY-MM') AS month, COUNT(*)::text AS new_customers FROM ( SELECT customer_id, MIN(order_date) AS first_order FROM public.orders WHERE org_id = $1 GROUP BY customer_id ) first_orders GROUP BY TO_CHAR(first_order, 'YYYY-MM') ORDER BY month LIMIT $2;",
    [orgId, 50],
    'new_customers_per_month'
  );

  // repeat_customers
  await run(
    "SELECT COUNT(DISTINCT customer_id)::text AS repeat_customers FROM public.orders WHERE org_id = $1 GROUP BY customer_id HAVING COUNT(*) > 1;",
    [orgId],
    'repeat_customers'
  );

  // price_paid_vs_list_price
  await run(
    "SELECT oi.product_id::text, p.list_price::float8 AS list_price, oi.unit_price::float8 AS price_paid, (oi.unit_price::float8 - p.list_price::float8)::text AS difference FROM public.order_items oi JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id WHERE p.org_id = $1 LIMIT $2;",
    [orgId, 50],
    'price_paid_vs_list_price'
  );

  // compare_designs: customer_cities
  const flatCities = await run(
    "SELECT customer_email::text, STRING_AGG(DISTINCT customer_city::text, ', ')::text AS cities FROM staging.flat_sales WHERE org_id = $1 GROUP BY customer_email",
    [orgId],
    'compare_designs - flat customer_cities'
  );

  const normCities = await run(
    "SELECT email::text, city::text AS city FROM public.customers WHERE org_id = $1",
    [orgId],
    'compare_designs - normalized customer_cities'
  );

  const aliceFlat = flatCities.find(r => r.customer_email === 'alice.chen@example.com');
  const aliceNorm = normCities.find(r => r.email === 'alice.chen@example.com');
  console.log('Alice Chen flat:', aliceFlat);
  console.log('Alice Chen normalized:', aliceNorm);

  // total_revenue
  const flatRev = await run(
    "SELECT SUM(unit_price::float8 * quantity::float8)::text AS flat_revenue FROM staging.flat_sales WHERE org_id = $1",
    [orgId],
    'compare_designs - flat total_revenue'
  );

  const normRev = await run(
    "SELECT SUM(unit_price * quantity)::text AS normalized_revenue FROM public.order_items WHERE org_id = $1",
    [orgId],
    'compare_designs - normalized total_revenue'
  );

  // product_name_variants
  await run(
    "SELECT product_name::text, COUNT(*)::text AS occurrences FROM staging.flat_sales WHERE org_id = $1 GROUP BY product_name HAVING COUNT(*) > 1",
    [orgId],
    'compare_designs - flat product_name_variants'
  );

  await run(
    "SELECT p.name::text AS product_name, COUNT(*)::text AS occurrences FROM public.order_items oi JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id WHERE oi.org_id = $1 GROUP BY p.name HAVING COUNT(*) > 1",
    [orgId],
    'compare_designs - normalized product_name_variants'
  );

  // Test nobody org
  await run(
    "SELECT c.name::text, c.email::text, COUNT(DISTINCT o.order_id)::text AS order_count FROM public.orders o JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id WHERE c.org_id = $1 GROUP BY c.name, c.email ORDER BY order_count DESC LIMIT $2;",
    ['nobody', 50],
    'best_customers (nobody)'
  );

  await pool.end();
  console.log('\n✅ All queries executed successfully');
}

main().catch(e => console.error(e)).finally(() => pool.end());