import { Client } from 'pg';
import * as fs from 'fs';
import { forTenant } from '../src/db';

// Patch Client.prototype.query BEFORE any other imports
// This will inject failures on order_items INSERT
const originalQuery = Client.prototype.query;
let fired = false;
Client.prototype.query = async function(this: Client, sql: string, params?: any[]) {
  // Debug: log all SQL
  // console.log('DEBUG SQL:', sql);
  if (/insert\s+into\s+(public\.)?order_items/i.test(sql)) {
    fired = true;
    // console.log('DEBUG: MATCHED order_items INSERT');
    // Case (i): inject pg error by running SELECT 1/0 (original insert must never run)
    // Case (ii): will be overridden per-case below
    return originalQuery.call(this, 'SELECT 1/0', []);
  }
  return originalQuery.call(this, sql, params);
};

import { runCreateOrder } from '../src/create-order';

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

const SCRATCH_ORG = 'scratch_org_c';

interface Env {
  HYPERDRIVE: { connectionString: string };
}

async function runAsOwner(fn: (client: Client) => Promise<any>) {
  const ownerUrl = vars['MIGRATE_DATABASE_URL'];
  if (!ownerUrl) {
    console.error('MIGRATE_DATABASE_URL not found in .dev.vars');
    process.exit(1);
  }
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
  });
}

async function main() {
  console.log('=== FIX 2: runCreateOrder wrapper test ===\n');

  const scratch = await seedScratchOrg();
  console.log('Seeded:', scratch);

  const env: Env = { HYPERDRIVE: { connectionString: connectorUrl } };
  const { customerId: scratchCust, prod1: scratchProd1 } = scratch;

  let allPassed = true;

  // Case (i) pg error 22012 on order_items INSERT
  console.log('\n--- (i) pg error 22012 on order_items INSERT ---');

  fired = false;
  let before1 = { orders: 0, items: 0 };
  await runAsOwner(async (c) => {
    const o = await c.query('SELECT COUNT(*) FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
    const i = await c.query('SELECT COUNT(*) FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
    before1 = { orders: parseInt(o.rows[0].count, 10), items: parseInt(i.rows[0].count, 10) };
  });

  let result1: any;
  try {
    result1 = await runCreateOrder(env, SCRATCH_ORG, {
      customerId: String(scratchCust),
      items: [{ productId: String(scratchProd1), quantity: 1 }]
    } as any);
  } finally {
    // Restore original query
    Client.prototype.query = originalQuery;
  }

  let after1 = { orders: 0, items: 0 };
  await runAsOwner(async (c) => {
    const o = await c.query('SELECT COUNT(*) FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
    const i = await c.query('SELECT COUNT(*) FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
    after1 = { orders: parseInt(o.rows[0].count, 10), items: parseInt(i.rows[0].count, 10) };
  });

  const rollback1 = before1.orders === after1.orders && before1.items === after1.items;
  console.log('MCP result:', JSON.stringify(result1));
  console.log('before - orders:', before1.orders, 'items:', before1.items);
  console.log('after  - orders:', after1.orders, 'items:', after1.items);
  console.log('rollback worked (counts unchanged):', rollback1 ? 'YES' : 'NO');
  console.log('user-facing isError:', result1.isError ? 'YES' : 'NO');
  console.log('hook fired (injection):', fired ? 'YES' : 'NO');

  // Case (ii) plain JS Error('boom') on order_items INSERT
  console.log('\n--- (ii) plain JS Error(\'boom\') on order_items INSERT ---');

  // Re-patch for case (ii) - throw Error 'boom'
  fired = false;
  Client.prototype.query = async function(this: Client, sql: string, params?: any[]) {
    if (/insert\s+into\s+(public\.)?order_items/i.test(sql)) {
      fired = true;
      return Promise.reject(new Error('boom'));
    }
    return originalQuery.call(this, sql, params);
  };

  let before2 = { orders: 0, items: 0 };
  await runAsOwner(async (c) => {
    const o = await c.query('SELECT COUNT(*) FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
    const i = await c.query('SELECT COUNT(*) FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
    before2 = { orders: parseInt(o.rows[0].count, 10), items: parseInt(i.rows[0].count, 10) };
  });

  let result2: any;
  try {
    result2 = await runCreateOrder(env, SCRATCH_ORG, {
      customerId: String(scratchCust),
      items: [{ productId: String(scratchProd1), quantity: 1 }]
    } as any);
  } finally {
    // Restore original query
    Client.prototype.query = originalQuery;
  }

  let after2 = { orders: 0, items: 0 };
  await runAsOwner(async (c) => {
    const o = await c.query('SELECT COUNT(*) FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
    const i = await c.query('SELECT COUNT(*) FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
    after2 = { orders: parseInt(o.rows[0].count, 10), items: parseInt(i.rows[0].count, 10) };
  });

  const rollback2 = before2.orders === after2.orders && before2.items === after2.items;
  console.log('MCP result:', JSON.stringify(result2));
  console.log('before - orders:', before2.orders, 'items:', before2.items);
  console.log('after  - orders:', after2.orders, 'items:', after2.items);
  console.log('rollback worked (counts unchanged):', rollback2 ? 'YES' : 'NO');
  console.log('user-facing isError:', result2.isError ? 'YES' : 'NO');
  console.log('hook fired (injection):', fired ? 'YES' : 'NO');
  const responseText2 = result2.content?.[0]?.text || '';
  console.log('response does not contain "boom":', !responseText2.includes('boom') ? 'YES' : 'NO');

  // Case (iii) success
  console.log('\n--- (iii) success ---');

  // Reset prototype patch for success case
  Client.prototype.query = originalQuery;

  let before3 = { orders: 0, items: 0 };
  await runAsOwner(async (c) => {
    const o = await c.query('SELECT COUNT(*) FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
    const i = await c.query('SELECT COUNT(*) FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
    before3 = { orders: parseInt(o.rows[0].count, 10), items: parseInt(i.rows[0].count, 10) };
  });

  const result3 = await runCreateOrder(env, SCRATCH_ORG, {
    customerId: String(scratchCust),
    items: [{ productId: String(scratchProd1), quantity: 1 }]
  } as any);

  let after3 = { orders: 0, items: 0 };
  await runAsOwner(async (c) => {
    const o = await c.query('SELECT COUNT(*) FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
    const i = await c.query('SELECT COUNT(*) FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
    after3 = { orders: parseInt(o.rows[0].count, 10), items: parseInt(i.rows[0].count, 10) };
  });

  const countsChanged3 = before3.orders !== after3.orders || before3.items !== after3.items;
  console.log('MCP result:', JSON.stringify(result3));
  console.log('before - orders:', before3.orders, 'items:', before3.items);
  console.log('after  - orders:', after3.orders, 'items:', after3.items);
  console.log('counts changed (order created):', countsChanged3 ? 'YES' : 'NO');
  console.log('user-facing isError:', result3.isError ? 'YES' : 'NO');

  // Case (iv) missing customer id gives "Customer or product not found. Check the id and try again."
  console.log('\n--- (iv) missing customer id gives "Customer or product not found. Check the id and try again." ---');

  const result4 = await runCreateOrder(env, SCRATCH_ORG, {
    customerId: '999999', // Does not exist
    items: [{ productId: String(scratchProd1), quantity: 1 }]
  } as any);

  console.log('MCP result:', JSON.stringify(result4));
  console.log('error message:', result4.content[0].text);
  const expectedMessage = 'Customer or product not found. Check the id and try again.';
  console.log('isCorrectMessage:', result4.content[0].text === expectedMessage ? 'YES' : 'NO');
  console.log('isError:', result4.isError ? 'YES' : 'NO');

  // Cleanup
  await cleanupScratchOrg();

  const remaining = await runAsOwner(async (c) => {
    const orders = await c.query('SELECT COUNT(*) FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
    const items = await c.query('SELECT COUNT(*) FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
    const products = await c.query('SELECT COUNT(*) FROM public.products WHERE org_id = $1', [SCRATCH_ORG]);
    const categories = await c.query('SELECT COUNT(*) FROM public.categories WHERE org_id = $1', [SCRATCH_ORG]);
    const customers = await c.query('SELECT COUNT(*) FROM public.customers WHERE org_id = $1', [SCRATCH_ORG]);
    return { orders: orders.rows[0].count, items: items.rows[0].count, products: products.rows[0].count, categories: categories.rows[0].count, customers: customers.rows[0].count };
  });
  console.log('\n=== CLEANUP VERIFICATION ===');
  console.log('Remaining rows:', JSON.stringify(remaining, null, 2));

  // Summary
  console.log('\n=== TEST SUMMARY ===');
  console.log('Case (i) pg error 22012: rollback=', rollback1 ? 'PASS' : 'FAIL', 'isError=', result1.isError ? 'PASS' : 'FAIL', 'hook=', fired ? 'YES' : 'NO');
  console.log('Case (ii) JS Error boom: rollback=', rollback2 ? 'PASS' : 'FAIL', 'isError=', result2.isError ? 'PASS' : 'FAIL', 'no "boom" in response=', !responseText2.includes('boom') ? 'PASS' : 'FAIL', 'hook=', fired ? 'YES' : 'NO');
  console.log('Case (iii) success: countsChanged=', countsChanged3 ? 'PASS' : 'FAIL', 'isError=', result3.isError ? 'FAIL' : 'PASS');
  console.log('Case (iv) missing customer: error=', result4.content[0].text === expectedMessage ? 'PASS' : 'FAIL', 'isError=', result4.isError ? 'PASS' : 'FAIL');

  const case1Pass = rollback1 && result1.isError === true && fired;
  const case2Pass = rollback2 && result2.isError === true && !responseText2.includes('boom') && fired;
  const case3Pass = countsChanged3 && result3.isError === false;
  const case4Pass = result4.content[0].text === expectedMessage && result4.isError === true;

  if (!case1Pass || !case2Pass || !case3Pass || !case4Pass) {
    allPassed = false;
  }

  process.exit(allPassed ? 0 : 1);
}

main().catch(e => { console.error(e); process.exit(1); });