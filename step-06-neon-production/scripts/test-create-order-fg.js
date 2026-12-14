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

const { createOrder, __test_setConflictCallback } = require('../dist/create-order');
const { forTenant } = require('../dist/db');

const SCRATCH_ORG = 'scratch_org_c';

async function runAsOwner(fn) {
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
  return await runAsOwner(async (c) => {
    await c.query('DELETE FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
    await c.query('DELETE FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
    await c.query('DELETE FROM public.products WHERE org_id = $1', [SCRATCH_ORG]);
    await c.query('DELETE FROM public.categories WHERE org_id = $1', [SCRATCH_ORG]);
    await c.query('DELETE FROM public.customers WHERE org_id = $1', [SCRATCH_ORG]);

    await c.query(
      `INSERT INTO public.customers (org_id, name, email, city) VALUES ($1, 'Scratch Customer', 'scratch@test.com', 'Test City') RETURNING customer_id`,
      [SCRATCH_ORG]
    );
    const cust = await c.query('SELECT customer_id FROM public.customers WHERE org_id = $1 AND email = $2', [SCRATCH_ORG, 'scratch@test.com']);
    const customerId = cust.rows[0].customer_id;

    await c.query(`INSERT INTO public.categories (org_id, name) VALUES ($1, 'Test Category') RETURNING category_id`, [SCRATCH_ORG]);
    const cat = await c.query('SELECT category_id FROM public.categories WHERE org_id = $1 AND name = $2', [SCRATCH_ORG, 'Test Category']);
    const categoryId = cat.rows[0].category_id;

    await c.query(`INSERT INTO public.products (org_id, name, category_id, list_price) VALUES ($1, 'Scratch Product 1', $2, '99.99') RETURNING product_id`, [SCRATCH_ORG, categoryId]);
    await c.query(`INSERT INTO public.products (org_id, name, category_id, list_price) VALUES ($1, 'Scratch Product 2', $2, '149.99') RETURNING product_id`, [SCRATCH_ORG, categoryId]);

    const prod1 = await c.query('SELECT product_id FROM public.products WHERE org_id = $1 AND name = $2', [SCRATCH_ORG, 'Scratch Product 1']);
    const prod2 = await c.query('SELECT product_id FROM public.products WHERE org_id = $1 AND name = $2', [SCRATCH_ORG, 'Scratch Product 2']);

    console.log('  Created customer_id:', customerId);
    console.log('  Created product_ids:', prod1.rows[0].product_id, prod2.rows[0].product_id);
    return { customerId, prod1: prod1.rows[0].product_id, prod2: prod2.rows[0].product_id };
  });
}

async function cleanupScratchOrg() {
  await runAsOwner(async (c) => {
    await c.query('DELETE FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
    await c.query('DELETE FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
    await c.query('DELETE FROM public.products WHERE org_id = $1', [SCRATCH_ORG]);
    await c.query('DELETE FROM public.categories WHERE org_id = $1', [SCRATCH_ORG]);
    await c.query('DELETE FROM public.customers WHERE org_id = $1', [SCRATCH_ORG]);
    console.log('  Deleted all scratch org rows');
  });
}

async function getOrderCount(orgId) {
  return await runAsOwner(async (c) => {
    const r = await c.query('SELECT COUNT(*) FROM public.orders WHERE org_id = $1', [orgId]);
    return parseInt(r.rows[0].count, 10);
  });
}

async function getOrderItemsCount(orgId) {
  return await runAsOwner(async (c) => {
    const r = await c.query('SELECT COUNT(*) FROM public.order_items WHERE org_id = $1', [orgId]);
    return parseInt(r.rows[0].count, 10);
  });
}

async function main() {
  console.log('Host:', new URL(connectorUrl).hostname);

  await cleanupScratchOrg();

  // Get demo product/customer IDs
  const demoIds = await forTenant({ HYPERDRIVE: { connectionString: connectorUrl } }, 'demo', async (c) => {
    const prod = await c.query('SELECT product_id FROM public.products WHERE org_id = $1 LIMIT 1', ['demo']);
    const cust = await c.query('SELECT customer_id FROM public.customers WHERE org_id = $1 LIMIT 1', ['demo']);
    return { demoProd: prod.rows[0]?.product_id, demoCust: cust.rows[0]?.customer_id };
  });
  console.log('Demo product_id:', demoIds.demoProd);
  console.log('Demo customer_id:', demoIds.demoCust);

  const scratch = await seedScratchOrg();
  const { customerId: scratchCust, prod1: scratchProd1, prod2: scratchProd2 } = scratch;

  const env = { HYPERDRIVE: { connectionString: connectorUrl } };

  // ---- f) REAL COLLISION TEST: 5 parallel create_order calls ----
  console.log('\n========== TEST f) PARALLEL COLLISION TEST (5 concurrent) ==========');
  let conflictCount = 0;
  __test_setConflictCallback((attempt, orderId) => {
    conflictCount++;
    console.log('  [CONFLICT] Attempt ' + attempt + ': ON CONFLICT hit for ' + orderId);
  });

  conflictCount = 0;

  const parallelInputs = Array(5).fill(null).map(() => ({
    customerId: String(scratchCust),
    items: [{ productId: String(scratchProd1), quantity: 1 }]
  }));

  const parallelResults = await Promise.all(
    parallelInputs.map(input => forTenant(env, SCRATCH_ORG, async (c) => createOrder(c, SCRATCH_ORG, input)))
  );

  console.log('\n  Parallel results:');
  parallelResults.forEach((r, i) => {
    console.log('    [' + i + '] ' + JSON.stringify(r));
  });

  const orderIds = parallelResults
    .filter(r => r.success)
    .map(r => r.orderId);
  const allDistinct = new Set(orderIds).size === orderIds.length;
  console.log('  Conflict callback hits:', conflictCount);
  console.log('  Distinct order IDs:', allDistinct ? 'YES' : 'NO', '(' + orderIds.join(', ') + ')');

  __test_setConflictCallback(null);

  // ---- g) PG ERROR SANITIZATION TEST ----
  console.log('\n========== TEST g) PG ERROR SANITIZATION ==========');

  // Mock client that throws a pg error on INSERT but returns valid SELECT results
  class MockClient {
    queryCount = 0;
    async query(sql, params) {
      this.queryCount++;
      if (sql.includes('SELECT customer_id FROM public.customers')) {
        return { rows: [{ customer_id: params[1] }], rowCount: 1 };
      }
      if (sql.includes('SELECT product_id, list_price FROM public.products')) {
        return { rows: [{ product_id: params[1], list_price: '99.99' }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO public.orders')) {
        const err = new Error('duplicate key value violates unique constraint "orders_pkey"');
        err.code = '23505';
        err.detail = 'Key (org_id, order_id)=(scratch_org_c, ORD-00001) already exists.';
        err.constraint = 'orders_pkey';
        err.schema = 'public';
        err.table = 'orders';
        throw err;
      }
      return { rows: [], rowCount: 0 };
    }
    on() {}
    async connect() {}
    async end() {}
  }

  const mockClient = new MockClient();
  const mockResult = await createOrder(mockClient, SCRATCH_ORG, {
    customerId: String(scratchCust),
    items: [{ productId: String(scratchProd1), quantity: 1 }]
  });
  console.log('Mock pg error result:', JSON.stringify(mockResult));
  const isSanitized = mockResult.error === 'Could not create order, please try again';
  console.log('  Sanitized (generic):', isSanitized);

  // Real pg error test
  console.log('\n  --- Real pg error test (trigger 22P02 with invalid customerId) ---');
  const beforeCount = await getOrderCount(SCRATCH_ORG);
  const beforeItemsCount = await getOrderItemsCount(SCRATCH_ORG);
  console.log('  Order count before:', beforeCount);
  console.log('  Order_items count before:', beforeItemsCount);

  const errorResult = await forTenant(env, SCRATCH_ORG, async (c) => {
    const input = {
      customerId: 'abc',
      items: [{ productId: String(scratchProd1), quantity: 1 }]
    };
    return createOrder(c, SCRATCH_ORG, input);
  });
  console.log('Error result:', JSON.stringify(errorResult));

  const afterCount = await getOrderCount(SCRATCH_ORG);
  const afterItemsCount = await getOrderItemsCount(SCRATCH_ORG);
  console.log('  Order count after:', afterCount);
  console.log('  Order_items count after:', afterItemsCount);
  console.log('  Transaction rolled back (counts unchanged):', beforeCount === afterCount && beforeItemsCount === afterItemsCount);

  await cleanupScratchOrg();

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