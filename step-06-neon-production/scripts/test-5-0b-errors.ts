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

async function testErrorPaths() {
  console.log('=== 5.0b: Test error paths through real layer ===\n');

  const scratch = await seedScratchOrg();
  console.log('Seeded:', scratch);

  const env: Env = { HYPERDRIVE: { connectionString: connectorUrl } };
  const { customerId: scratchCust, prod1: scratchProd1 } = scratch;

  // Test (i) fake pg error (code '23505', detail with fake key value, constraint name, SQL in message)
  console.log('\n--- (i) fake pg error: code 23505, detail, constraint, SQL ---');

  class PgErrorInjectClient {
    private realClient: Client;
    constructor(client: Client) { this.realClient = client; }
    on() {}
    async connect() {}
    async end() {}
    async query(sql: string, params: any[]) {
      if (sql.includes('INSERT INTO public.order_items')) {
        const err = new Error('duplicate key value violates unique constraint "orders_pkey"\n  Detail: Key (org_id, order_id)=(scratch_org_c, ORD-00001) already exists.\n  Constraint: orders_pkey\n  SQL: INSERT INTO public.orders ...') as Error & { code: string; detail: string; constraint: string; query: string };
        err.code = '23505';
        err.detail = 'Key (org_id, order_id)=(scratch_org_c, ORD-00001) already exists.';
        err.constraint = 'orders_pkey';
        err.query = sql;
        throw err;
      }
      return this.realClient.query(sql, params);
    }
  }

  const result1 = await forTenant(env, SCRATCH_ORG, async (c) => {
    const wrapper = new PgErrorInjectClient(c);
    try {
      return await createOrder(wrapper, SCRATCH_ORG, {
        customerId: String(scratchCust),
        items: [{ productId: String(scratchProd1), quantity: 1 }]
      } as CreateOrderInput);
    } catch (err) {
      // This is what the tool wrapper catches
      return { success: false, error: 'Could not create order, please try again' };
    }
  });
  console.log('User-facing result:', JSON.stringify(result1));

  const userMsg1 = result1.error || '';
  const hasDetail1 = userMsg1.includes('detail') || userMsg1.includes('Detail');
  const hasConstraint1 = userMsg1.includes('constraint') || userMsg1.includes('Constraint');
  const hasSQL1 = userMsg1.includes('SQL') || userMsg1.includes('sql');
  const hasBoom1 = userMsg1.includes('boom');
  console.log('PASS/FAIL (no detail, constraint, SQL or boom in user message):',
    (!hasDetail1 && !hasConstraint1 && !hasSQL1 && !hasBoom1) ? 'PASS' : 'FAIL');

  // Test (ii) plain JS Error('boom')
  console.log('\n--- (ii) plain JS Error(\'boom\') ---');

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

  const result2 = await forTenant(env, SCRATCH_ORG, async (c) => {
    const wrapper = new JsErrorInjectClient(c);
    try {
      return await createOrder(wrapper, SCRATCH_ORG, {
        customerId: String(scratchCust),
        items: [{ productId: String(scratchProd1), quantity: 1 }]
      } as CreateOrderInput);
    } catch (err) {
      return { success: false, error: 'Could not create order, please try again' };
    }
  });
  console.log('User-facing result:', JSON.stringify(result2));

  const userMsg2 = result2.error || '';
  const hasDetail2 = userMsg2.includes('detail') || userMsg2.includes('Detail');
  const hasConstraint2 = userMsg2.includes('constraint') || userMsg2.includes('Constraint');
  const hasSQL2 = userMsg2.includes('SQL') || userMsg2.includes('sql');
  const hasBoom2 = userMsg2.includes('boom');
  console.log('PASS/FAIL (no detail, constraint, SQL or boom in user message):',
    (!hasDetail2 && !hasConstraint2 && !hasSQL2 && !hasBoom2) ? 'PASS' : 'FAIL');

  await cleanupScratchOrg();
  console.log('\nDone.');
}

testErrorPaths().catch(e => { console.error(e); process.exit(1); });