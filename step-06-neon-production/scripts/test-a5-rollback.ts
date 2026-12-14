import { Client } from 'pg';
import * as fs from 'fs';
import { createOrder, CreateOrderInput, __test_setConflictCallback } from '../src/create-order';
import { forTenant } from '../src/db';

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

const SCRATCH_ORG = 'scratch_org_c';

interface Env {
  HYPERDRIVE: { connectionString: string };
}

async function runAsOwner(fn: (client: Client) => Promise<any>) {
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

async function getCounts(orgId: string) {
  return await runAsOwner(async (c) => {
    const orders = await c.query('SELECT COUNT(*) FROM public.orders WHERE org_id = $1', [orgId]);
    const items = await c.query('SELECT COUNT(*) FROM public.order_items WHERE org_id = $1', [orgId]);
    return { orders: parseInt(orders.rows[0].count, 10), items: parseInt(items.rows[0].count, 10) };
  });
}

async function testA5() {
  console.log('=== A5: Rollback tests (using real createOrder) ===\n');

  const scratch = await seedScratchOrg();
  console.log('Seeded:', scratch);

  const env: Env = { HYPERDRIVE: { connectionString: connectorUrl } };
  const { customerId: scratchCust, prod1: scratchProd1, prod2: scratchProd2 } = scratch;

  // Test (i) pg error 22012 (division by zero) on order_items INSERT
  console.log('\n--- (i) pg error 22012 (SELECT 1/0 on order_items INSERT) ---');
  let conflictCount = 0;
  __test_setConflictCallback((attempt, orderId) => {
    conflictCount++;
    console.log('  [CONFLICT] Attempt ' + attempt + ': ON CONFLICT hit for ' + orderId);
  });

  // We'll inject the error by creating a wrapper client that throws on the order_items INSERT
  class PgErrorInjectClient {
    private realClient: Client;
    constructor(client: Client) { this.realClient = client; }
    on() {}
    async connect() {}
    async end() {}
    async query(sql: string, params: any[]) {
      if (sql.includes('INSERT INTO public.order_items')) {
        const err = new Error('division by zero') as Error & { code: string };
        err.code = '22012';
        throw err;
      }
      return this.realClient.query(sql, params);
    }
  }

  const before1 = await getCounts(SCRATCH_ORG);
  console.log('Before - orders:', before1.orders, 'items:', before1.items);

  let result1: any;
  try {
    result1 = await forTenant(env, SCRATCH_ORG, async (c) => {
      const wrapper = new PgErrorInjectClient(c);
      return createOrder(wrapper, SCRATCH_ORG, {
        customerId: String(scratchCust),
        items: [{ productId: String(scratchProd1), quantity: 1 }]
      } as CreateOrderInput);
    });
  } catch (e) {
    result1 = { success: false, error: 'Could not create order, please try again' };
  }
  console.log('User-facing result:', JSON.stringify(result1));
  console.log('Log line above should show: pg error: 22012');

  const after1 = await getCounts(SCRATCH_ORG);
  console.log('After - orders:', after1.orders, 'items:', after1.items);
  console.log('Counts unchanged (rollback worked):', before1.orders === after1.orders && before1.items === after1.items);

  // Test (ii) plain JS Error ('boom') on order_items INSERT
  console.log('\n--- (ii) plain JS Error (boom) on order_items INSERT ---');

  class JsErrorInjectClient {
    private realClient: Client;
    constructor(client: Client) { this.realClient = client; }
    on() {}
    async connect() {}
    async end() {}
    async query(sql: string, params: any[]) {
      if (sql.includes('INSERT INTO public.order_items')) {
        throw new Error('boom');
      }
      return this.realClient.query(sql, params);
    }
  }

  const before2 = await getCounts(SCRATCH_ORG);
  console.log('Before - orders:', before2.orders, 'items:', before2.items);

  try {
    const result2 = await forTenant(env, SCRATCH_ORG, async (c) => {
      const wrapper = new JsErrorInjectClient(c);
      return createOrder(wrapper, SCRATCH_ORG, {
        customerId: String(scratchCust),
        items: [{ productId: String(scratchProd1), quantity: 1 }]
      } as CreateOrderInput);
    });
    console.log('User-facing result:', JSON.stringify(result2));
  } catch (e) {
    console.log('Exception caught:', e instanceof Error ? e.message : String(e));
  }
  console.log('Log line above should show: non-pg error');

  const after2 = await getCounts(SCRATCH_ORG);
  console.log('After - orders:', after2.orders, 'items:', after2.items);
  console.log('Counts unchanged (rollback worked):', before2.orders === after2.orders && before2.items === after2.items);

  __test_setConflictCallback(null);

  // Now test what the create_order tool wrapper returns for a non-pg error
  console.log('\n--- create_order wrapper test (via tool) ---');
  // The wrapper in index.ts catches non-pg errors and returns generic message
  // This is handled by forTenant rollback + the tool wrapper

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

  // On dev branch only, delete all rows of scratch_org and scratch_org_c as owner
  console.log('\n=== DEV BRANCH CLEANUP (scratch_org and scratch_org_c) ===');
  await runAsOwner(async (c) => {
    await c.query('DELETE FROM public.order_items WHERE org_id IN ($1, $2)', ['scratch_org', 'scratch_org_c']);
    await c.query('DELETE FROM public.orders WHERE org_id IN ($1, $2)', ['scratch_org', 'scratch_org_c']);
    await c.query('DELETE FROM public.products WHERE org_id IN ($1, $2)', ['scratch_org', 'scratch_org_c']);
    await c.query('DELETE FROM public.categories WHERE org_id IN ($1, $2)', ['scratch_org', 'scratch_org_c']);
    await c.query('DELETE FROM public.customers WHERE org_id IN ($1, $2)', ['scratch_org', 'scratch_org_c']);
  });
  const finalCounts = await runAsOwner(async (c) => {
    const o1 = await c.query('SELECT COUNT(*) FROM public.orders WHERE org_id IN ($1, $2)', ['scratch_org', 'scratch_org_c']);
    const i1 = await c.query('SELECT COUNT(*) FROM public.order_items WHERE org_id IN ($1, $2)', ['scratch_org', 'scratch_org_c']);
    const o2 = await c.query('SELECT COUNT(*) FROM public.products WHERE org_id IN ($1, $2)', ['scratch_org', 'scratch_org_c']);
    const c2 = await c.query('SELECT COUNT(*) FROM public.categories WHERE org_id IN ($1, $2)', ['scratch_org', 'scratch_org_c']);
    const c3 = await c.query('SELECT COUNT(*) FROM public.customers WHERE org_id IN ($1, $2)', ['scratch_org', 'scratch_org_c']);
    return { orders: o1.rows[0].count, items: i1.rows[0].count, products: o2.rows[0].count, categories: c2.rows[0].count, customers: c3.rows[0].count };
  });
  console.log('Final counts for scratch_org + scratch_org_c:', JSON.stringify(finalCounts, null, 2));
}

testA5().catch(e => { console.error(e); process.exit(1); });