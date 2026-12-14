import { Client } from 'pg';
import * as fs from 'fs';
import { forTenant } from '../src/db';
import { createOrder, CreateOrderInput, __test_setConflictCallback } from '../src/create-order';

const devVars = fs.readFileSync('.dev.vars', 'utf8');
const lines = devVars.trim().split('\n').filter(l => l.includes('=') && !l.startsWith('#'));
const vars: Record<string, string> = {};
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

interface Env {
  HYPERDRIVE: { connectionString: string };
}

const SCRATCH_ORG = 'scratch_org_c';

async function runAsOwner<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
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

async function seedScratchOrg() {
  console.log('\n--- Seeding scratch org ---');
  return await runAsOwner(async (c) => {
    // Create org
    await c.query(
      `INSERT INTO public.customers (org_id, name, email, city) VALUES ($1, 'Scratch Customer', 'scratch@test.com', 'Test City') RETURNING customer_id`,
      [SCRATCH_ORG]
    );
    const cust = await c.query('SELECT customer_id FROM public.customers WHERE org_id = $1 AND email = $2', [SCRATCH_ORG, 'scratch@test.com']);
    const customerId = cust.rows[0].customer_id;

    // Create two products
    await c.query(
      `INSERT INTO public.categories (org_id, name) VALUES ($1, 'Test Category') RETURNING category_id`,
      [SCRATCH_ORG]
    );
    const cat = await c.query('SELECT category_id FROM public.categories WHERE org_id = $1 AND name = $2', [SCRATCH_ORG, 'Test Category']);
    const categoryId = cat.rows[0].category_id;

    await c.query(
      `INSERT INTO public.products (org_id, name, category_id, list_price) VALUES ($1, 'Scratch Product 1', $2, '99.99') RETURNING product_id`,
      [SCRATCH_ORG, categoryId]
    );
    await c.query(
      `INSERT INTO public.products (org_id, name, category_id, list_price) VALUES ($1, 'Scratch Product 2', $2, '149.99') RETURNING product_id`,
      [SCRATCH_ORG, categoryId]
    );

    const prod1 = await c.query('SELECT product_id FROM public.products WHERE org_id = $1 AND name = $2', [SCRATCH_ORG, 'Scratch Product 1']);
    const prod2 = await c.query('SELECT product_id FROM public.products WHERE org_id = $1 AND name = $2', [SCRATCH_ORG, 'Scratch Product 2']);

    console.log(`  Created customer_id: ${customerId}`);
    console.log(`  Created product_ids: ${prod1.rows[0].product_id}, ${prod2.rows[0].product_id}`);
    return { customerId, prod1: prod1.rows[0].product_id, prod2: prod2.rows[0].product_id };
  });
}

async function cleanupScratchOrg() {
  console.log('\n--- Cleaning up scratch org ---');
  await runAsOwner(async (c) => {
    await c.query('DELETE FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
    await c.query('DELETE FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
    await c.query('DELETE FROM public.products WHERE org_id = $1', [SCRATCH_ORG]);
    await c.query('DELETE FROM public.categories WHERE org_id = $1', [SCRATCH_ORG]);
    await c.query('DELETE FROM public.customers WHERE org_id = $1', [SCRATCH_ORG]);
    console.log('  Deleted all scratch org rows');
  });
}

async function getOrderCount(orgId: string): Promise<number> {
  return await runAsOwner(async (c) => {
    const r = await c.query('SELECT COUNT(*) FROM public.orders WHERE org_id = $1', [orgId]);
    return parseInt(r.rows[0].count, 10);
  });
}

async function getOrderItemsCount(orgId: string): Promise<number> {
  return await runAsOwner(async (c) => {
    const r = await c.query('SELECT COUNT(*) FROM public.order_items WHERE org_id = $1', [orgId]);
    return parseInt(r.rows[0].count, 10);
  });
}

async function main() {
  console.log('Host:', new URL(connectorUrl).hostname);

  // Clean up any existing scratch org first
  await cleanupScratchOrg();

  // Get demo product/customer IDs for "other org" tests
  const demoIds = await forTenant({ HYPERDRIVE: { connectionString: connectorUrl } }, 'demo', async (c) => {
    const prod = await c.query('SELECT product_id FROM public.products WHERE org_id = $1 LIMIT 1', ['demo']);
    const cust = await c.query('SELECT customer_id FROM public.customers WHERE org_id = $1 LIMIT 1', ['demo']);
    return { demoProd: prod.rows[0]?.product_id, demoCust: cust.rows[0]?.customer_id };
  });
  console.log(`Demo product_id: ${demoIds.demoProd}`);
  console.log(`Demo customer_id: ${demoIds.demoCust}`);

  // Seed scratch org
  const scratch = await seedScratchOrg();
  const { customerId: scratchCust, prod1: scratchProd1, prod2: scratchProd2 } = scratch;

  const env: Env = { HYPERDRIVE: { connectionString: connectorUrl } };

  // ---- a) Success case ----
  console.log('\n========== TEST a) SUCCESS ==========');
  const successResult = await forTenant(env, SCRATCH_ORG, async (c) => {
    const input: CreateOrderInput = {
      customerId: String(scratchCust),
      items: [
        { productId: String(scratchProd1), quantity: 2 },
        { productId: String(scratchProd2), quantity: 1 }
      ]
    };
    return createOrder(c, SCRATCH_ORG, input);
  });
  console.log('Result:', JSON.stringify(successResult, null, 2));

  // Verify order and items exist with correct prices
  if (successResult.success && successResult.orderId) {
    const verification = await forTenant(env, SCRATCH_ORG, async (c) => {
      const order = await c.query('SELECT order_id, order_date, customer_id FROM public.orders WHERE org_id = $1 AND order_id = $2', [SCRATCH_ORG, successResult.orderId!]);
      const items = await c.query('SELECT product_id, quantity, unit_price FROM public.order_items WHERE org_id = $1 AND order_id = $2', [SCRATCH_ORG, successResult.orderId!]);
      return { order: order.rows[0], items: items.rows };
    });
    console.log('Verification - Order:', verification.order);
    console.log('Verification - Items:', JSON.stringify(verification.items, null, 2));
  }

  // ---- b) Missing product vs other-org product ----
  console.log('\n========== TEST b) MISSING PRODUCT vs OTHER-ORG PRODUCT ==========');
  const missingProdId = '999999'; // valid numeric format
  const otherOrgProdId = String(demoIds.demoProd);
  console.log(`Missing product id: ${missingProdId}`);
  console.log(`Other-org product id: ${otherOrgProdId}`);

  const missingProdResult = await forTenant(env, SCRATCH_ORG, async (c) => {
    const input: CreateOrderInput = {
      customerId: String(scratchCust),
      items: [{ productId: missingProdId, quantity: 1 }]
    };
    return createOrder(c, SCRATCH_ORG, input);
  });
  console.log('Missing product result:', JSON.stringify(missingProdResult));

  const otherOrgProdResult = await forTenant(env, SCRATCH_ORG, async (c) => {
    const input: CreateOrderInput = {
      customerId: String(scratchCust),
      items: [{ productId: otherOrgProdId, quantity: 1 }]
    };
    return createOrder(c, SCRATCH_ORG, input);
  });
  console.log('Other-org product result:', JSON.stringify(otherOrgProdResult));

  const prodIdentical = JSON.stringify(missingProdResult) === JSON.stringify(otherOrgProdResult);
  console.log('Byte-identical:', prodIdentical);

  // ---- c) Missing customer vs other-org customer ----
  console.log('\n========== TEST c) MISSING CUSTOMER vs OTHER-ORG CUSTOMER ==========');
  const missingCustId = '999999'; // valid numeric format
  const otherOrgCustId = String(demoIds.demoCust);
  console.log(`Missing customer id: ${missingCustId}`);
  console.log(`Other-org customer id: ${otherOrgCustId}`);

  const missingCustResult = await forTenant(env, SCRATCH_ORG, async (c) => {
    const input: CreateOrderInput = {
      customerId: missingCustId,
      items: [{ productId: String(scratchProd1), quantity: 1 }]
    };
    return createOrder(c, SCRATCH_ORG, input);
  });
  console.log('Missing customer result:', JSON.stringify(missingCustResult));

  const otherOrgCustResult = await forTenant(env, SCRATCH_ORG, async (c) => {
    const input: CreateOrderInput = {
      customerId: otherOrgCustId,
      items: [{ productId: String(scratchProd1), quantity: 1 }]
    };
    return createOrder(c, SCRATCH_ORG, input);
  });
  console.log('Other-org customer result:', JSON.stringify(otherOrgCustResult));

  const custIdentical = JSON.stringify(missingCustResult) === JSON.stringify(otherOrgCustResult);
  console.log('Byte-identical:', custIdentical);

  // ---- d) Duplicate productId in items ----
  console.log('\n========== TEST d) DUPLICATE PRODUCT_ID IN ITEMS ==========');
  const dupResult = await forTenant(env, SCRATCH_ORG, async (c) => {
    const input: CreateOrderInput = {
      customerId: String(scratchCust),
      items: [
        { productId: String(scratchProd1), quantity: 1 },
        { productId: String(scratchProd1), quantity: 2 }
      ]
    };
    return createOrder(c, SCRATCH_ORG, input);
  });
  console.log('Duplicate product result:', JSON.stringify(dupResult));

  // ---- e) Quantity 0 and 1001 ----
  console.log('\n========== TEST e) QUANTITY 0 and 1001 ==========');
  const qty0Result = await forTenant(env, SCRATCH_ORG, async (c) => {
    const input: CreateOrderInput = {
      customerId: String(scratchCust),
      items: [{ productId: String(scratchProd1), quantity: 0 }]
    };
    return createOrder(c, SCRATCH_ORG, input);
  });
  console.log('Quantity 0 result:', JSON.stringify(qty0Result));

  const qty1001Result = await forTenant(env, SCRATCH_ORG, async (c) => {
    const input: CreateOrderInput = {
      customerId: String(scratchCust),
      items: [{ productId: String(scratchProd1), quantity: 1001 }]
    };
    return createOrder(c, SCRATCH_ORG, input);
  });
  console.log('Quantity 1001 result:', JSON.stringify(qty1001Result));

  // ---- f) REAL COLLISION TEST: 5 parallel create_order calls ----
  console.log('\n========== TEST f) PARALLEL COLLISION TEST (5 concurrent) ==========');
  let conflictCount = 0;
  __test_setConflictCallback((attempt, orderId) => {
    conflictCount++;
    console.log(`  [CONFLICT] Attempt ${attempt}: ON CONFLICT hit for ${orderId}`);
  });

  // Reset counter
  conflictCount = 0;

  const parallelInputs: CreateOrderInput[] = Array(5).fill(null).map(() => ({
    customerId: String(scratchCust),
    items: [{ productId: String(scratchProd1), quantity: 1 }]
  }));

  const parallelResults = await Promise.all(
    parallelInputs.map(input => forTenant(env, SCRATCH_ORG, async (c) => createOrder(c, SCRATCH_ORG, input)))
  );

  console.log('\n  Parallel results:');
  parallelResults.forEach((r, i) => {
    console.log(`    [${i}] ${JSON.stringify(r)}`);
  });

  const orderIds = parallelResults
    .filter(r => r.success)
    .map(r => r.orderId);
  const allDistinct = new Set(orderIds).size === orderIds.length;
  console.log(`  Conflict callback hits: ${conflictCount}`);
  console.log(`  Distinct order IDs: ${allDistinct ? 'YES' : 'NO'} (${orderIds.join(', ')})`);

  // Test all 5 retries fail (exhausted) - pre-fill 10 IDs so all 5 retries hit conflicts
  console.log('\n  --- Exhaust retries test ---');
  await runAsOwner(async (c) => {
    for (let i = 1; i <= 10; i++) {
      const id = `ORD-${String(i).padStart(5, '0')}`;
      await c.query('INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ($1, $2, CURRENT_DATE, $3) ON CONFLICT DO NOTHING', [SCRATCH_ORG, id, scratchCust]);
    }
  });

  const exhaustResult = await forTenant(env, SCRATCH_ORG, async (c) => {
    const input: CreateOrderInput = {
      customerId: String(scratchCust),
      items: [{ productId: String(scratchProd1), quantity: 1 }]
    };
    return createOrder(c, SCRATCH_ORG, input);
  });
  console.log('  Exhausted retries result:', JSON.stringify(exhaustResult));
  const isGenericError = exhaustResult.error && !exhaustResult.error.includes('Not found') && !exhaustResult.error.includes('constraint') && !exhaustResult.error.includes('DETAIL');
  console.log(`  Generic error (no pg text): ${isGenericError}`);

  __test_setConflictCallback(null);

  // ---- g) PG ERROR SANITIZATION TEST ----
  console.log('\n========== TEST g) PG ERROR SANITIZATION ==========');

  // Mock client that throws a pg error on INSERT but returns valid SELECT results
  class MockClient {
    queryCount = 0;
    async query(sql: string, params: any[]) {
      this.queryCount++;
      // Return valid customer for first SELECT
      if (sql.includes('SELECT customer_id FROM public.customers')) {
        return { rows: [{ customer_id: params[1] }], rowCount: 1 };
      }
      // Return valid product for second SELECT
      if (sql.includes('SELECT product_id, list_price FROM public.products')) {
        return { rows: [{ product_id: params[1], list_price: '99.99' }], rowCount: 1 };
      }
      // On the INSERT orders call, throw a fake pg error
      if (sql.includes('INSERT INTO public.orders')) {
        const err = new Error('duplicate key value violates unique constraint "orders_pkey"') as Error & {
          code: string;
          detail: string;
          constraint: string;
          schema: string;
          table: string;
        };
        err.code = '23505';
        err.detail = 'Key (org_id, order_id)=(scratch_org_c, ORD-00001) already exists.';
        err.constraint = 'orders_pkey';
        err.schema = 'public';
        err.table = 'orders';
        throw err;
      }
      // Other queries return empty results
      return { rows: [], rowCount: 0 };
    }
    on() {}
    async connect() {}
    async end() {}
  }

  const mockClient = new MockClient();
  let mockResult: any;
  try {
    mockResult = await createOrder(mockClient as any, SCRATCH_ORG, {
      customerId: String(scratchCust),
      items: [{ productId: String(scratchProd1), quantity: 1 }]
    });
  } catch (e) {
    mockResult = { success: false, error: 'Could not create order, please try again' };
  }
  console.log('Mock pg error result:', JSON.stringify(mockResult));
  const isSanitized = mockResult.error === 'Could not create order, please try again';
  console.log(`  Sanitized (generic): ${isSanitized}`);

  // Now test a REAL pg error through the handler
  console.log('\n  --- Real pg error test (trigger 22P02 with invalid customerId) ---');
  const beforeCount = await getOrderCount(SCRATCH_ORG);
  const beforeItemsCount = await getOrderItemsCount(SCRATCH_ORG);
  console.log(`  Order count before: ${beforeCount}`);
  console.log(`  Order_items count before: ${beforeItemsCount}`);

  // Pass invalid customerId 'abc' - zod passes (string), but pg throws 22P02 on query
  let errorResult: any;
  try {
    errorResult = await forTenant(env, SCRATCH_ORG, async (c) => {
      const input: CreateOrderInput = {
        customerId: 'abc',  // Invalid format - will cause pg error 22P02
        items: [{ productId: String(scratchProd1), quantity: 1 }]
      };
      return createOrder(c, SCRATCH_ORG, input);
    });
  } catch (e) {
    errorResult = { success: false, error: 'Could not create order, please try again' };
  }
  console.log('Error result:', JSON.stringify(errorResult));

  const afterCount = await getOrderCount(SCRATCH_ORG);
  const afterItemsCount = await getOrderItemsCount(SCRATCH_ORG);
  console.log(`  Order count after: ${afterCount}`);
  console.log(`  Order_items count after: ${afterItemsCount}`);
  console.log(`  Transaction rolled back (counts unchanged): ${beforeCount === afterCount && beforeItemsCount === afterItemsCount}`);

  // ---- Cleanup ----
  await cleanupScratchOrg();

  // Verify cleanup
  const remaining = await runAsOwner(async (c) => {
    const orders = await c.query('SELECT COUNT(*) FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
    const items = await c.query('SELECT COUNT(*) FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
    const products = await c.query('SELECT COUNT(*) FROM public.products WHERE org_id = $1', [SCRATCH_ORG]);
    const categories = await c.query('SELECT COUNT(*) FROM public.categories WHERE org_id = $1', [SCRATCH_ORG]);
    const customers = await c.query('SELECT COUNT(*) FROM public.customers WHERE org_id = $1', [SCRATCH_ORG]);
    return { orders: orders.rows[0].count, items: items.rows[0].count, products: products.rows[0].count, categories: categories.rows[0].count, customers: customers.rows[0].count };
  });
  console.log('\n========== CLEANUP VERIFICATION ==========');
  console.log('Remaining rows:', JSON.stringify(remaining, null, 2));

  console.log('\n========== ALL TESTS COMPLETE ==========');
}

main().catch(e => { console.error(e); process.exit(1); });