import { Client } from 'pg';
import * as fs from 'fs';
import { forTenant } from '../src/db';
import { getSalesSummary, SalesSummaryResult, SalesSummaryData } from '../src/get-sales-summary';

const devVars = fs.readFileSync('.dev.vars', 'utf8');
const lines = devVars.trim().split('\n').filter(l => l.includes('=') && !l.startsWith('#'));
const vars: Record<string, string> = {};
for (const line of lines) {
  const [key, ...rest] = line.split('=');
  const val = rest.join('=').trim();
  vars[key.trim()] = val.replace(/^['"]|['"]$/g, '');
}

const password = vars['PASSWORD'];
const connectorUrl = `postgresql://step06_connector:${password}@ep-billowing-breeze-bedjgiz3.c-9.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require`;

interface Env {
  HYPERDRIVE: { connectionString: string };
}

// Mock client that throws a fake pg error
class MockPgErrorClient {
  async query(sql: string, params: any[]) {
    const err = new Error('duplicate key value violates unique constraint "orders_pkey"') as Error & { code: string; detail: string; constraint: string; query: string };
    err.code = '23505';
    err.detail = 'Key (org_id, order_id)=(demo, ORD-00001) already exists.';
    err.constraint = 'orders_pkey';
    err.query = sql;
    throw err;
  }
  on() {}
  async connect() {}
  async end() {}
}

// Mock client that throws a plain JS Error
class MockJsErrorClient {
  async query(sql: string, params: any[]) {
    throw new Error('boom');
  }
  on() {}
  async connect() {}
  async end() {}
}

async function runMockTest(name: string, client: any) {
  console.log(`\n--- Mock test: ${name} ---`);
  const result = await getSalesSummary(client, 'demo', 'month', undefined, undefined, 20);
  console.log('User-facing message:', result.error || JSON.stringify({ groupBy: result.groupBy, data: result.data }));
  const hasDetail = result.error && (result.error.includes('detail') || result.error.includes('constraint') || result.error.includes('Key (') || result.error.includes('orders_pkey') || result.error.includes('boom'));
  console.log('PASS/FAIL (no detail/constraint/SQL/boom in user message):', hasDetail ? 'FAIL' : 'PASS');
  return !hasDetail;
}

async function main() {
  console.log('Host:', new URL(connectorUrl).hostname);

  const env: Env = { HYPERDRIVE: { connectionString: connectorUrl } };

  // B2: a) group by month
  console.log('\n--- B2a: group by month ---');
  const a = await forTenant(env, 'demo', async (c) => getSalesSummary(c, 'demo', 'month', undefined, undefined, 20));
  console.log('Result:', JSON.stringify(a, null, 2));

  // B2: b) group by product
  console.log('\n--- B2b: group by product ---');
  const b = await forTenant(env, 'demo', async (c) => getSalesSummary(c, 'demo', 'product', undefined, undefined, 20));
  console.log('Result:', JSON.stringify(b, null, 2));

  // B2: c) group by customer
  console.log('\n--- B2c: group by customer ---');
  const cResult = await forTenant(env, 'demo', async (c) => getSalesSummary(c, 'demo', 'customer', undefined, undefined, 20));
  console.log('Result:', JSON.stringify(cResult, null, 2));

  // B2: d) group by month with date filter
  console.log('\n--- B2d: group by month with dateFrom 2024-06-01 dateTo 2024-06-30 ---');
  const d = await forTenant(env, 'demo', async (c) => getSalesSummary(c, 'demo', 'month', '2024-06-01', '2024-06-30', 20));
  console.log('Result:', JSON.stringify(d, null, 2));

  // B2: e) group by product limit 3
  console.log('\n--- B2e: group by product limit 3 ---');
  const e = await forTenant(env, 'demo', async (c) => getSalesSummary(c, 'demo', 'product', undefined, undefined, 3));
  console.log('Result:', JSON.stringify(e, null, 2));

  // B2: f) group by customer limit 3
  console.log('\n--- B2f: group by customer limit 3 ---');
  const f = await forTenant(env, 'demo', async (c) => getSalesSummary(c, 'demo', 'customer', undefined, undefined, 3));
  console.log('Result:', JSON.stringify(f, null, 2));

  // B3: Prove numbers
  console.log('\n=== B3: Prove numbers ===');

  // Raw total
  const rawTotal = await forTenant(env, 'demo', async (c) => {
    const r = await c.query('SELECT SUM(unit_price * quantity) FROM public.order_items WHERE org_id = $1', ['demo']);
    return parseFloat(r.rows[0].sum);
  });
  console.log('Raw SUM(unit_price * quantity) for demo:', rawTotal);

  const sumA = a.data.reduce((acc: number, row: SalesSummaryData) => acc + parseFloat(row.total), 0);
  const sumB = b.data.reduce((acc: number, row: SalesSummaryData) => acc + parseFloat(row.total), 0);
  const sumC = cResult.data.reduce((acc: number, row: SalesSummaryData) => acc + parseFloat(row.total), 0);
  console.log('Sum of a) month totals:', sumA.toFixed(2), '- Match:', Math.abs(sumA - rawTotal) < 0.01);
  console.log('Sum of b) product totals:', sumB.toFixed(2), '- Match:', Math.abs(sumB - rawTotal) < 0.01);
  console.log('Sum of c) customer totals:', sumC.toFixed(2), '- Match:', Math.abs(sumC - rawTotal) < 0.01);

  // Raw June 2024
  const rawJune = await forTenant(env, 'demo', async (c) => {
    const r = await c.query(`
      SELECT SUM(oi.unit_price * oi.quantity)
      FROM public.order_items oi
      JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      WHERE o.org_id = $1 AND o.order_date >= $2 AND o.order_date <= $3
    `, ['demo', '2024-06-01', '2024-06-30']);
    return parseFloat(r.rows[0].sum);
  });
  const sumD = d.data.reduce((acc: number, row: SalesSummaryData) => acc + parseFloat(row.total), 0);
  console.log('Raw June 2024 total:', rawJune.toFixed(2));
  console.log('Sum of d) June totals:', sumD.toFixed(2), '- Match:', Math.abs(sumD - rawJune) < 0.01);

  // Top 3
  console.log('\n--- e) top 3 products by total DESC ---');
  e.data.forEach((row: SalesSummaryData, i: number) => console.log(`  ${i+1}. ${row.product}: ${row.total}`));
  console.log('\n--- f) top 3 customers by total DESC ---');
  f.data.forEach((row: SalesSummaryData, i: number) => console.log(`  ${i+1}. ${row.customer}: ${row.total}`));

  // B4: matrix_org_a and matrix_org_b
  console.log('\n=== B4: matrix_org_a and matrix_org_b ===');
  const aResult = await forTenant(env, 'matrix_org_a', async (c) => getSalesSummary(c, 'matrix_org_a', 'month', undefined, undefined, 20));
  console.log('matrix_org_a:', JSON.stringify(aResult, null, 2));
  const bResult = await forTenant(env, 'matrix_org_b', async (c) => getSalesSummary(c, 'matrix_org_b', 'month', undefined, undefined, 20));
  console.log('matrix_org_b:', JSON.stringify(bResult, null, 2));

  // Error handling tests - validation errors
  console.log('\n=== Validation error tests ===');

  const invalidGroupBy = await getSalesSummary({} as any, 'demo', 'invalid' as any, undefined, undefined, 20);
  console.log('Invalid groupBy - user-facing:', invalidGroupBy.error || JSON.stringify({ groupBy: invalidGroupBy.groupBy, data: invalidGroupBy.data }));

  const invalidDate = await getSalesSummary({} as any, 'demo', 'month', 'not-a-date', undefined, 20);
  console.log('Invalid date string - user-facing:', invalidDate.error || JSON.stringify({ groupBy: invalidDate.groupBy, data: invalidDate.data }));

  const invalidDate2 = await getSalesSummary({} as any, 'demo', 'month', '2024-02-31', undefined, 20);
  console.log('Invalid date 2024-02-31 - user-facing:', invalidDate2.error || JSON.stringify({ groupBy: invalidDate2.groupBy, data: invalidDate2.data }));

  const dateFromAfter = await getSalesSummary({} as any, 'demo', 'month', '2024-07-01', '2024-06-01', 20);
  console.log('dateFrom > dateTo - user-facing:', dateFromAfter.error || JSON.stringify({ groupBy: dateFromAfter.groupBy, data: dateFromAfter.data }));

  // Mock error tests
  console.log('\n=== Mock error tests ===');
  const pgPass = await runMockTest('pg error (23505)', new MockPgErrorClient());
  const jsPass = await runMockTest('plain JS Error (boom)', new MockJsErrorClient());

  console.log('\n=== Summary ===');
  console.log('PG error test:', pgPass ? 'PASS' : 'FAIL');
  console.log('JS error test:', jsPass ? 'PASS' : 'FAIL');
}

main().catch(e => { console.error(e); process.exit(1); });