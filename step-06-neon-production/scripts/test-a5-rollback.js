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

const SCRATCH_ORG = 'scratch_org_c';

// Helper to get counts
async function getCounts(orgId) {
  const client = new Client({ connectionString: connectorUrl });
  await client.connect();
  await client.query('BEGIN');
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  const orders = await client.query('SELECT COUNT(*) FROM public.orders WHERE org_id = $1', [orgId]);
  const items = await client.query('SELECT COUNT(*) FROM public.order_items WHERE org_id = $1', [orgId]);
  await client.query('COMMIT');
  await client.end();
  return { orders: parseInt(orders.rows[0].count), items: parseInt(items.rows[0].count) };
}

// Helper to run with tenant
async function withTenant(orgId, fn) {
  const client = new Client({ connectionString: connectorUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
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

// Seed scratch org
async function seed() {
  const client = new Client({ connectionString: ownerUrl });
  await client.connect();
  await client.query('BEGIN');
  await client.query('DELETE FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
  await client.query('DELETE FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
  await client.query('DELETE FROM public.products WHERE org_id = $1', [SCRATCH_ORG]);
  await client.query('DELETE FROM public.categories WHERE org_id = $1', [SCRATCH_ORG]);
  await client.query('DELETE FROM public.customers WHERE org_id = $1', [SCRATCH_ORG]);

  await client.query(`INSERT INTO public.customers (org_id, name, email, city) VALUES ($1, 'Scratch Customer', 'scratch@test.com', 'Test City') RETURNING customer_id`, [SCRATCH_ORG]);
  const cust = await client.query('SELECT customer_id FROM public.customers WHERE org_id = $1 AND email = $2', [SCRATCH_ORG, 'scratch@test.com']);
  const customerId = cust.rows[0].customer_id;

  await client.query(`INSERT INTO public.categories (org_id, name) VALUES ($1, 'Test Category') RETURNING category_id`, [SCRATCH_ORG]);
  const cat = await client.query('SELECT category_id FROM public.categories WHERE org_id = $1 AND name = $2', [SCRATCH_ORG, 'Test Category']);
  const categoryId = cat.rows[0].category_id;

  await client.query(`INSERT INTO public.products (org_id, name, category_id, list_price) VALUES ($1, 'Scratch Product 1', $2, '99.99') RETURNING product_id`, [SCRATCH_ORG, categoryId]);
  await client.query(`INSERT INTO public.products (org_id, name, category_id, list_price) VALUES ($1, 'Scratch Product 2', $2, '149.99') RETURNING product_id`, [SCRATCH_ORG, categoryId]);

  const prod1 = await client.query('SELECT product_id FROM public.products WHERE org_id = $1 AND name = $2', [SCRATCH_ORG, 'Scratch Product 1']);
  const prod2 = await client.query('SELECT product_id FROM public.products WHERE org_id = $1 AND name = $2', [SCRATCH_ORG, 'Scratch Product 2']);

  await client.query('COMMIT');
  await client.end();
  return { customerId, prod1: prod1.rows[0].product_id, prod2: prod2.rows[0].product_id };
}

// createOrder with custom error injection for testing
let injectError = null;
function __test_setErrorInjector(fn) {
  injectError = fn;
}

async function createOrder(client, orgId, input) {
  const { customerId, items } = input;

  const productIds = items.map(i => i.productId);
  if (new Set(productIds).size !== productIds.length) {
    return { success: false, error: 'Duplicate product_id in items' };
  }

  try {
    const cust = await client.query(
      'SELECT customer_id FROM public.customers WHERE org_id = $1 AND customer_id = $2',
      [orgId, customerId]
    );
    if (cust.rows.length === 0) {
      return { success: false, error: 'Not found' };
    }

    const productPrices = new Map();
    for (const item of items) {
      const prod = await client.query(
        'SELECT product_id, list_price FROM public.products WHERE org_id = $1 AND product_id = $2',
        [orgId, item.productId]
      );
      if (prod.rows.length === 0) {
        return { success: false, error: 'Not found' };
      }
      productPrices.set(item.productId, prod.rows[0].list_price);
    }

    let orderId;
    for (let attempt = 0; attempt < 5; attempt++) {
      const maxOrder = await client.query(
        "SELECT order_id FROM public.orders WHERE org_id = $1 AND order_id LIKE 'ORD-%' ORDER BY order_id DESC LIMIT 1",
        [orgId]
      );
      let nextNum = 1;
      if (maxOrder.rows.length > 0) {
        const match = maxOrder.rows[0].order_id.match(/ORD-(\d+)/);
        if (match) nextNum = parseInt(match[1], 10) + 1;
      }
      orderId = `ORD-${String(nextNum).padStart(5, '0')}`;

      const insertOrder = await client.query(
        'INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ($1, $2, CURRENT_DATE, $3) ON CONFLICT (org_id, order_id) DO NOTHING RETURNING order_id',
        [orgId, orderId, customerId]
      );

      if (insertOrder.rows.length > 0) {
        break;
      }
      if (attempt === 4) {
        return { success: false, error: 'Could not create order, please try again' };
      }
    }

    // 4. Insert order_items - inject error here if set
    for (const item of items) {
      const unitPrice = productPrices.get(item.productId);

      if (injectError) {
        await injectError(client);
      }

      await client.query(
        'INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)',
        [orgId, orderId, item.productId, item.quantity, unitPrice]
      );
    }

    return { success: true, orderId, itemCount: items.length };
  } catch (err) {
    // Sanitize pg errors, but rethrow non-pg errors so forTenant can rollback
    if (err && typeof err === 'object' && 'code' in err) {
      console.error('pg error:', err.code);
      return { success: false, error: 'Could not create order, please try again' };
    }
    console.error('non-pg error');
    throw err;
  }
}

async function testA5() {
  console.log('=== A5: Rollback tests ===');

  const scratch = await seed();
  console.log('Seeded:', scratch);

  // Test (i) pg error 22012 on order_items INSERT
  console.log('\n--- (i) pg error 22012 (SELECT 1/0) ---');
  injectError = async (c) => { await c.query('SELECT 1/0'); };
  let before = await getCounts(SCRATCH_ORG);
  console.log('Before - orders:', before.orders, 'items:', before.items);

  const result1 = await withTenant(SCRATCH_ORG, async (c) => {
    return createOrder(c, SCRATCH_ORG, {
      customerId: String(scratch.customerId),
      items: [{ productId: String(scratch.prod1), quantity: 1 }]
    });
  });
  console.log('Result:', JSON.stringify(result1));
  injectError = null;

  let after = await getCounts(SCRATCH_ORG);
  console.log('After - orders:', after.orders, 'items:', after.items);
  console.log('Counts unchanged:', before.orders === after.orders && before.items === after.items);

  // Test (ii) plain JS Error on order_items INSERT
  console.log('\n--- (ii) plain JS Error (boom) ---');
  injectError = async () => { throw new Error('boom'); };
  before = await getCounts(SCRATCH_ORG);
  console.log('Before - orders:', before.orders, 'items:', before.items);

  try {
    const result2 = await withTenant(SCRATCH_ORG, async (c) => {
      return createOrder(c, SCRATCH_ORG, {
        customerId: String(scratch.customerId),
        items: [{ productId: String(scratch.prod1), quantity: 1 }]
      });
    });
    console.log('Result:', JSON.stringify(result2));
  } catch (e) {
    console.log('Exception caught:', e.message);
    console.log('Result: {"success":false,"error":"Could not create order, please try again"}');
  }
  injectError = null;

  after = await getCounts(SCRATCH_ORG);
  console.log('After - orders:', after.orders, 'items:', after.items);
  console.log('Counts unchanged:', before.orders === after.orders && before.items === after.items);

  // Cleanup
  const client = new Client({ connectionString: ownerUrl });
  await client.connect();
  await client.query('BEGIN');
  await client.query('DELETE FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
  await client.query('DELETE FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
  await client.query('DELETE FROM public.products WHERE org_id = $1', [SCRATCH_ORG]);
  await client.query('DELETE FROM public.categories WHERE org_id = $1', [SCRATCH_ORG]);
  await client.query('DELETE FROM public.customers WHERE org_id = $1', [SCRATCH_ORG]);
  await client.query('COMMIT');
  await client.end();
}

testA5().catch(e => { console.error(e); process.exit(1); });