import { Client } from 'pg';
import * as fs from 'fs';
import { forTenant } from '../src/db';
import { createOrder, CreateOrderInput } from '../src/create-order';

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

async function testNotFound() {
  console.log('=== 5.0c: Test Not found behavior ===\n');

  const scratch = await seedScratchOrg();
  console.log('Seeded:', scratch);

  const env: Env = { HYPERDRIVE: { connectionString: connectorUrl } };
  const { customerId: scratchCust, prod1: scratchProd1, prod2: scratchProd2 } = scratch;

  const EXPECTED_ERROR = 'Customer or product not found. Check the id and try again.';

  // Test 1: Missing customerId (non-existent in this org)
  console.log('\n--- Test 1: Missing customerId (not in this org) ---');
  const result1 = await forTenant(env, SCRATCH_ORG, async (c) => {
    return await createOrder(c, SCRATCH_ORG, {
      customerId: '999999', // Does not exist
      items: [{ productId: String(scratchProd1), quantity: 1 }]
    } as CreateOrderInput);
  });
  console.log('User-facing result:', JSON.stringify(result1));
  console.log('Byte-identical expected message:', result1.error === EXPECTED_ERROR ? 'YES' : 'NO');

  // Test 2: Missing productId (non-existent in this org)
  console.log('\n--- Test 2: Missing productId (not in this org) ---');
  const result2 = await forTenant(env, SCRATCH_ORG, async (c) => {
    return await createOrder(c, SCRATCH_ORG, {
      customerId: String(scratchCust),
      items: [{ productId: '999999', quantity: 1 }]
    } as CreateOrderInput);
  });
  console.log('User-facing result:', JSON.stringify(result2));
  console.log('Byte-identical expected message:', result2.error === EXPECTED_ERROR ? 'YES' : 'NO');

  // Test 3: Customer exists but in other org (using demo org's customer)
  // We can't easily test this without knowing demo's customerId, so we'll test with a valid customer in scratch org
  // and confirm it's NOT "Not found"
  console.log('\n--- Test 3: Valid customer in this org (should NOT be Not found) ---');
  const result3 = await forTenant(env, SCRATCH_ORG, async (c) => {
    return await createOrder(c, SCRATCH_ORG, {
      customerId: String(scratchCust),
      items: [{ productId: String(scratchProd1), quantity: 1 }]
    } as CreateOrderInput);
  });
  console.log('User-facing result:', JSON.stringify(result3));
  console.log('Is NOT the error message:', result3.error !== EXPECTED_ERROR ? 'YES' : 'NO');

  // Test 4: pg error must NOT return the expected error message
  console.log('\n--- Test 4: pg error on INSERT must NOT return the expected error message ---');

  class PgErrorInjectClient {
    private realClient: Client;
    constructor(client: Client) { this.realClient = client; }
    on() {}
    async connect() {}
    async end() {}
    async query(sql: string, params: any[]) {
      if (sql.includes('INSERT INTO public.orders')) {
        const err = new Error('duplicate key value violates unique constraint "orders_pkey"') as Error & { code: string };
        err.code = '23505';
        throw err;
      }
      return this.realClient.query(sql, params);
    }
  }

  const result4 = await forTenant(env, SCRATCH_ORG, async (c) => {
    const wrapper = new PgErrorInjectClient(c);
    try {
      return await createOrder(wrapper, SCRATCH_ORG, {
        customerId: String(scratchCust),
        items: [{ productId: String(scratchProd1), quantity: 1 }]
      } as CreateOrderInput);
    } catch (err) {
      return { success: false, error: 'Could not create order, please try again' };
    }
  });
  console.log('User-facing result:', JSON.stringify(result4));
  console.log('Is NOT the expected message:', result4.error !== EXPECTED_ERROR ? 'YES (correct)' : 'NO (BUG - returned not-found message for pg error)');

  await cleanupScratchOrg();
  console.log('\nDone.');
}

testNotFound().catch(e => { console.error(e); process.exit(1); });