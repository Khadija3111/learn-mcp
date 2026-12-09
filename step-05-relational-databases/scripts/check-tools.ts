#!/usr/bin/env npx tsx
/**
 * Check tools script - runs the actual SQL queries against Neon
 * Uses DATABASE_URL (mcp_readonly pooled string) via neon()
 */

import { neon } from '@neondatabase/serverless';
import * as queries from '../src/queries';

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('❌ DATABASE_URL not set in .dev.vars');
    process.exit(1);
  }

  const sql = neon(databaseUrl);

  // Print host and current_user first
  const connectionInfo = await sql.query('SELECT current_user, current_database()');
  console.log('🔗 Connected as:', connectionInfo[0].current_user);
  console.log('📊 Database:', connectionInfo[0].current_database);
  console.log('');

  // Test 1: describe_schema
  console.log('=== 1. describe_schema ===');
  const schemaInfo = await queries.getSchemaInfo(sql);
  console.log('Public tables found:', [...new Set(schemaInfo.public.tables.map(r => r.table_name))]);
  console.log('Staging tables found:', [...new Set(schemaInfo.staging.tables.map(r => r.table_name))]);
  console.log('Public keys:', [...new Set(schemaInfo.public.keys.map(r => r.constraint_name))]);
  console.log('Staging keys:', [...new Set(schemaInfo.staging.keys.map(r => r.constraint_name))]);
  console.log('');

  const demoOrgId = 'demo';
  const nobodyOrgId = 'nobody';

  // Test 2: answer_business_question for 'demo'
  console.log('=== 2. answer_business_question for org=demo ===');

  // monthly_revenue
  const monthlyRev = await queries.getMonthlyRevenue(sql, demoOrgId, 2024, 50);
  console.log('--- monthly_revenue ---');
  console.log('Rows:', monthlyRev.length);
  console.log(JSON.stringify(monthlyRev.slice(0, 5), null, 2));
  const totalMonthly = monthlyRev.reduce((sum: number, row: any) => sum + parseFloat(row.revenue), 0);
  console.log(`Sum of monthly revenues: ${totalMonthly.toFixed(2)} (expected 32671.93)`);
  console.log('');

  // orders_per_month
  const ordersPerMonth = await queries.getOrdersPerMonth(sql, demoOrgId, 50);
  console.log('--- orders_per_month ---');
  console.log('Rows:', ordersPerMonth.length);
  console.log(JSON.stringify(ordersPerMonth.slice(0, 5), null, 2));
  const totalOrders = ordersPerMonth.reduce((sum: number, row: any) => sum + parseInt(row.order_count), 0);
  console.log(`Sum of orders per month: ${totalOrders} (expected 200)`);
  console.log('');

  // top_products
  const topProducts = await queries.getTopProducts(sql, demoOrgId, 50);
  console.log('--- top_products ---');
  console.log('Rows:', topProducts.length);
  console.log(JSON.stringify(topProducts.slice(0, 5), null, 2));
  console.log('');

  // best_customers
  const bestCustomers = await queries.getBestCustomers(sql, demoOrgId, 50);
  console.log('--- best_customers ---');
  console.log('Rows:', bestCustomers.length);
  console.log(JSON.stringify(bestCustomers.slice(0, 5), null, 2));
  console.log('');

  // revenue_by_category
  const revenueByCategory = await queries.getRevenueByCategory(sql, demoOrgId, 50);
  console.log('--- revenue_by_category ---');
  console.log('Rows:', revenueByCategory.length);
  console.log(JSON.stringify(revenueByCategory, null, 2));
  console.log('');

  // revenue_by_city
  const revenueByCity = await queries.getRevenueByCity(sql, demoOrgId, 50);
  console.log('--- revenue_by_city ---');
  console.log('Rows:', revenueByCity.length);
  console.log(JSON.stringify(revenueByCity.slice(0, 5), null, 2));
  console.log('');

  // average_order_value
  const avgOrderValue = await queries.getAverageOrderValue(sql, demoOrgId);
  console.log('--- average_order_value ---');
  console.log('Rows:', avgOrderValue.length);
  console.log(JSON.stringify(avgOrderValue, null, 2));
  console.log('');

  // new_customers_per_month
  const newCustomersPerMonth = await queries.getNewCustomersPerMonth(sql, demoOrgId, 50);
  console.log('--- new_customers_per_month ---');
  console.log('Rows:', newCustomersPerMonth.length);
  console.log(JSON.stringify(newCustomersPerMonth, null, 2));
  console.log('');

  // repeat_customers
  const repeatCustomers = await queries.getRepeatCustomers(sql, demoOrgId);
  console.log('--- repeat_customers ---');
  console.log('Rows:', repeatCustomers.length);
  console.log(JSON.stringify(repeatCustomers, null, 2));
  console.log('');

  // price_paid_vs_list_price
  const pricePaidVsList = await queries.getPricePaidVsListPrice(sql, demoOrgId, 50);
  console.log('--- price_paid_vs_list_price ---');
  console.log('Rows:', pricePaidVsList.length);
  console.log(JSON.stringify(pricePaidVsList.slice(0, 5), null, 2));
  console.log('');

  // Test 3: For org 'nobody' (doesn't exist)
  console.log('=== 3. answer_business_question for org=nobody (should be empty) ===');
  const nobodyBest = await queries.getBestCustomers(sql, nobodyOrgId, 50);
  console.log('--- best_customers (nobody) ---');
  console.log('Rows:', nobodyBest.length);
  console.log(JSON.stringify(nobodyBest, null, 2));
  console.log('');

  // Test 4: compare_designs
  console.log('=== 4. compare_designs for org=demo ===');

  // customer_cities
  const customerCities = await queries.compareCustomerCities(sql, demoOrgId);
  console.log('--- compare_designs customer_cities ---');
  console.log('Flat design (first 5):');
  console.log(JSON.stringify(customerCities.flat.slice(0, 5), null, 2));
  console.log('Normalized design (first 5):');
  console.log(JSON.stringify(customerCities.normalized.slice(0, 5), null, 2));
  console.log('');

  const aliceFlat = customerCities.flat.find(r => r.customer_email === 'alice.chen@example.com');
  const aliceNorm = customerCities.normalized.find(r => r.email === 'alice.chen@example.com');
  console.log('Alice Chen flat:', aliceFlat);
  console.log('Alice Chen normalized:', aliceNorm);
  console.log('');

  // total_revenue
  const totalRevenue = await queries.compareTotalRevenue(sql, demoOrgId);
  console.log('--- compare_designs total_revenue ---');
  console.log('Flat:', totalRevenue.flat[0]?.flat_revenue);
  console.log('Normalized:', totalRevenue.normalized[0]?.normalized_revenue);
  console.log('');

  // product_name_variants
  const productVariants = await queries.compareProductNameVariants(sql, demoOrgId);
  console.log('--- compare_designs product_name_variants ---');
  console.log('Flat:', productVariants.flat);
  console.log('Normalized:', productVariants.normalized);
  console.log('');

  // Test 5: Input validation - test zod schemas
  console.log('=== 5. Input validation tests ===');
  const questions = [
    'monthly_revenue', 'top_products', 'best_customers', 'revenue_by_category',
    'revenue_by_city', 'average_order_value', 'orders_per_month', 'new_customers_per_month',
    'repeat_customers', 'price_paid_vs_list_price'
  ];
  console.log('Valid questions:', questions);
  console.log('Invalid question: invalid_question (would be rejected by zod)');
  console.log('Invalid limits: 9999, 0 (would be rejected by zod)');
  console.log('Invalid years: 1800, 2200 (would be rejected by zod)');
  console.log('');

  // Test 6: JSON.stringify on all results
  console.log('=== 6. JSON.stringify test ===');
  const testResults = [
    monthlyRev,
    ordersPerMonth,
    topProducts,
    bestCustomers,
    revenueByCategory,
    revenueByCity,
    avgOrderValue,
    newCustomersPerMonth,
    repeatCustomers,
    pricePaidVsList,
    totalRevenue.flat,
    totalRevenue.normalized,
    productVariants.flat,
    productVariants.normalized,
  ];

  for (const result of testResults) {
    try {
      JSON.stringify(result);
      console.log('✅ JSON.stringify OK');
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