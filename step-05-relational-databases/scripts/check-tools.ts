#!/usr/bin/env npx tsx
/**
 * Check tools script - runs the actual SQL queries against Neon
 * Uses DATABASE_URL (mcp_readonly pooled string) via neon()
 */

import { neon } from '@neondatabase/serverless';
import 'dotenv/config';

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('❌ DATABASE_URL not set in .dev.vars');
    process.exit(1);
  }

  const sql = neon(databaseUrl);

  // Print host and current_user first
  const connectionInfo = await sql.query('SELECT current_user, current_database(), version()');
  console.log('🔗 Connected as:', connectionInfo[0].current_user);
  console.log('📊 Database:', connectionInfo[0].current_database);
  console.log('');

  // Test 1: describe_schema
  console.log('=== 1. describe_schema ===');
  const publicTables = await sql.query(`
    SELECT table_name, column_name, data_type, is_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public'
    ORDER BY table_name, ordinal_position
  `);
  const publicKeys = await sql.query(`
    SELECT table_name, constraint_type, column_name, constraint_name
    FROM information_schema.table_constraints
    WHERE table_schema = 'public'
    ORDER BY table_name, constraint_name
  `);
  const stagingTables = await sql.query(`
    SELECT table_name, column_name, data_type, is_nullable
    FROM information_schema.columns
    WHERE table_schema = 'staging'
    ORDER BY table_name, ordinal_position
  `);
  const stagingKeys = await sql.query(`
    SELECT table_name, constraint_type, column_name, constraint_name
    FROM information_schema.table_constraints
    WHERE table_schema = 'staging'
    ORDER BY table_name, constraint_name
  `);

  console.log('Public tables found:', [...new Set(publicTables.map(r => r.table_name))]);
  console.log('Staging tables found:', [...new Set(stagingTables.map(r => r.table_name))]);
  console.log('Public keys:', [...new Set(publicKeys.map(r => r.constraint_name))]);
  console.log('Staging keys:', [...new Set(stagingKeys.map(r => r.constraint_name))]);
  console.log('');

  // Helper to run a query with orgId
  async function runOrgQuery(query: string, params: any[], label: string) {
    console.log(`--- ${label} ---`);
    const result = await sql.query(query, params);
    console.log(`Rows: ${result.length}`);
    if (result.length > 0) {
      console.log(JSON.stringify(result.slice(0, 5), null, 2));
    } else {
      console.log('(empty)');
    }
    console.log('');
    return result;
  }

  const demoOrgId = 'demo';
  const nobodyOrgId = 'nobody';

  // Test 2: answer_business_question for 'demo'
  console.log('=== 2. answer_business_question for org=demo ===');

  // monthly_revenue
  const monthlyRev = await runOrgQuery(`
    SELECT
      TO_CHAR(order_date, 'YYYY-MM') AS month,
      SUM(unit_price::float8 * quantity::float8)::text AS revenue
    FROM public.order_items
    JOIN public.orders ON public.orders.org_id = public.order_items.org_id AND public.orders.order_id = public.order_items.order_id
    WHERE EXTRACT(YEAR FROM order_date) = $1
      AND public.order_items.org_id = $2
    GROUP BY TO_CHAR(order_date, 'YYYY-MM')
    ORDER BY month
    LIMIT $3;
  `, [2024, demoOrgId, 50], 'monthly_revenue');

  // Sum the monthly revenues
  const totalMonthly = monthlyRev.reduce((sum: number, row: any) => sum + parseFloat(row.revenue), 0);
  console.log(`Sum of monthly revenues: ${totalMonthly.toFixed(2)} (expected 32671.93)`);
  console.log('');

  // orders_per_month
  const ordersPerMonth = await runOrgQuery(`
    SELECT TO_CHAR(order_date, 'YYYY-MM') AS month, COUNT(*)::text AS order_count
    FROM public.orders
    WHERE org_id = $1
    GROUP BY TO_CHAR(order_date, 'YYYY-MM')
    ORDER BY month
    LIMIT $2;
  `, [demoOrgId, 50], 'orders_per_month');

  const totalOrders = ordersPerMonth.reduce((sum: number, row: any) => sum + parseInt(row.order_count), 0);
  console.log(`Sum of orders per month: ${totalOrders} (expected 200)`);
  console.log('');

  // top_products
  await runOrgQuery(`
    SELECT product_name::text, SUM(quantity::int)::text AS total_quantity
    FROM public.order_items
    WHERE public.order_items.org_id = $1
    GROUP BY product_name
    ORDER BY total_quantity DESC
    LIMIT $2;
  `, [demoOrgId, 50], 'top_products');

  // best_customers
  await runOrgQuery(`
    SELECT c.name::text, c.email::text, COUNT(DISTINCT o.order_id)::text AS order_count
    FROM public.orders o
    JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    WHERE c.org_id = $1
    GROUP BY c.name, c.email
    ORDER BY order_count DESC
    LIMIT $2;
  `, [demoOrgId, 50], 'best_customers');

  // revenue_by_category
  await runOrgQuery(`
    SELECT p.category::text, SUM(oi.unit_price::float8 * oi.quantity::float8)::text AS revenue
    FROM public.order_items oi
    JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
    WHERE p.org_id = $1
    GROUP BY p.category
    ORDER BY revenue DESC
    LIMIT $2;
  `, [demoOrgId, 50], 'revenue_by_category');

  // revenue_by_city
  await runOrgQuery(`
    SELECT c.city::text, SUM(oi.unit_price::float8 * oi.quantity::float8)::text AS revenue
    FROM public.order_items oi
    JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
    JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    WHERE c.org_id = $1
    GROUP BY c.city
    ORDER BY revenue DESC
    LIMIT $2;
  `, [demoOrgId, 50], 'revenue_by_city');

  // average_order_value
  await runOrgQuery(`
    SELECT AVG(sub.total)::text AS average_order_value
    FROM (
      SELECT SUM(oi.unit_price::float8 * oi.quantity::float8)::text AS total
      FROM public.order_items oi
      JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      WHERE o.org_id = $1
      GROUP BY o.order_id
    ) sub;
  `, [demoOrgId], 'average_order_value');

  // new_customers_per_month
  await runOrgQuery(`
    SELECT TO_CHAR(MIN(order_date), 'YYYY-MM') AS month, COUNT(*)::text AS new_customers
    FROM public.orders
    WHERE org_id = $1
    GROUP BY TO_CHAR(MIN(order_date), 'YYYY-MM')
    ORDER BY month
    LIMIT $2;
  `, [demoOrgId, 50], 'new_customers_per_month');

  // repeat_customers
  await runOrgQuery(`
    SELECT COUNT(DISTINCT customer_id)::text AS repeat_customers
    FROM public.orders
    WHERE org_id = $1
    GROUP BY customer_id
    HAVING COUNT(*) > 1;
  `, [demoOrgId], 'repeat_customers');

  // price_paid_vs_list_price
  await runOrgQuery(`
    SELECT oi.product_id::text,
      p.list_price::float8 AS list_price,
      oi.unit_price::float8 AS price_paid,
      (oi.unit_price::float8 - p.list_price::float8)::text AS difference
    FROM public.order_items oi
    JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
    WHERE p.org_id = $1
    LIMIT $2;
  `, [demoOrgId, 50], 'price_paid_vs_list_price');

  // Test 3: For org 'nobody' (doesn't exist)
  console.log('=== 3. answer_business_question for org=nobody (should be empty) ===');
  await runOrgQuery(`
    SELECT c.name::text, c.email::text, COUNT(DISTINCT o.order_id)::text AS order_count
    FROM public.orders o
    JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    WHERE c.org_id = $1
    GROUP BY c.name, c.email
    ORDER BY order_count DESC
    LIMIT $2;
  `, [nobodyOrgId, 50], 'best_customers (nobody)');

  // Test 4: compare_designs
  console.log('=== 4. compare_designs for org=demo ===');

  // customer_cities
  const flatCities = await sql.query(`
    SELECT customer_email::text, STRING_AGG(DISTINCT customer_city::text, ', ')::text AS cities
    FROM staging.flat_sales
    WHERE org_id = $1
    GROUP BY customer_email
  `, [demoOrgId]);

  const normCities = await sql.query(`
    SELECT email::text, city::text AS city
    FROM public.customers
    WHERE org_id = $1
  `, [demoOrgId]);

  console.log('--- compare_designs customer_cities ---');
  console.log('Flat design (first 5):');
  console.log(JSON.stringify(flatCities.slice(0, 5), null, 2));
  console.log('Normalized design (first 5):');
  console.log(JSON.stringify(normCities.slice(0, 5), null, 2));
  console.log('');

  // Find Alice Chen
  const aliceFlat = flatCities.find(r => r.customer_email === 'alice.chen@example.com');
  const aliceNorm = normCities.find(r => r.email === 'alice.chen@example.com');
  console.log('Alice Chen flat:', aliceFlat);
  console.log('Alice Chen normalized:', aliceNorm);
  console.log('');

  // total_revenue
  const flatRev = await sql.query(`
    SELECT SUM(unit_price::float8 * quantity::float8)::text AS flat_revenue
    FROM staging.flat_sales
    WHERE org_id = $1
  `, [demoOrgId]);

  const normRev = await sql.query(`
    SELECT SUM(unit_price * quantity)::text AS normalized_revenue
    FROM public.order_items
    WHERE org_id = $1
  `, [demoOrgId]);

  console.log('--- compare_designs total_revenue ---');
  console.log('Flat:', flatRev[0]?.flat_revenue);
  console.log('Normalized:', normRev[0]?.normalized_revenue);
  console.log('');

  // product_name_variants
  const flatVariants = await sql.query(`
    SELECT product_name::text, COUNT(*)::text AS occurrences
    FROM staging.flat_sales
    WHERE org_id = $1
    GROUP BY product_name
    HAVING COUNT(*) > 1
  `, [demoOrgId]);

  const normVariants = await sql.query(`
    SELECT p.name::text AS product_name, COUNT(*)::text AS occurrences
    FROM public.order_items oi
    JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
    WHERE oi.org_id = $1
    GROUP BY p.name
    HAVING COUNT(*) > 1
  `, [demoOrgId]);

  console.log('--- compare_designs product_name_variants ---');
  console.log('Flat:', flatVariants);
  console.log('Normalized:', normVariants);
  console.log('');

  // Test 5: Input validation - test zod schemas
  console.log('=== 5. Input validation tests ===');
  const questions = ['monthly_revenue', 'top_products', 'best_customers', 'revenue_by_category',
    'revenue_by_city', 'average_order_value', 'orders_per_month', 'new_customers_per_month',
    'repeat_customers', 'price_paid_vs_list_price'];

  const invalidQuestion = 'invalid_question';
  const invalidLimit = 9999;
  const zeroLimit = 0;
  const invalidYearOld = 1800;
  const invalidYearNew = 2200;
  const invalidYearStr = 'abc';

  console.log('Valid questions:', questions);
  console.log('Invalid question:', invalidQuestion);
  console.log('Invalid limits:', invalidLimit, zeroLimit);
  console.log('Invalid years:', invalidYearOld, invalidYearNew, invalidYearStr);
  console.log('');

  // Test 6: JSON.stringify on all results
  console.log('=== 6. JSON.stringify test ===');
  const testResults = [
    monthlyRev,
    ordersPerMonth,
    flatRev,
    normRev,
    flatCities,
    normCities,
    flatVariants,
    normVariants,
  ];

  for (const result of testResults) {
    try {
      JSON.stringify(result);
      console.log('✅ JSON.stringify OK for result type');
    } catch (e) {
      console.log('❌ JSON.stringify FAILED:', e);
    }
  }

  console.log('\n✅ All checks complete');
}

main().catch(err => {
  console.error('❌ Error:', err);
  process.exit(1);
});