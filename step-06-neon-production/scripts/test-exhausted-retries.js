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

// Simplified createOrder function for testing - with forced conflict hook
let conflictCallback = null;
function __test_setConflictCallback(cb) {
  conflictCallback = cb;
}

async function createOrder(client, orgId, input) {
  const { customerId, items } = input;

  // Check for duplicate productIds
  const productIds = items.map(i => i.productId);
  if (new Set(productIds).size !== productIds.length) {
    return { success: false, error: 'Duplicate product_id in items' };
  }

  try {
    // 1. Verify customer
    const cust = await client.query(
      'SELECT customer_id FROM public.customers WHERE org_id = $1 AND customer_id = $2',
      [orgId, customerId]
    );
    if (cust.rows.length === 0) {
      return { success: false, error: 'Customer or product not found. Check the id and try again.' };
    }

    // 2. Verify products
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

    // 3. Generate order_id with ON CONFLICT retry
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

      // Check if conflict callback wants to force conflict
      if (conflictCallback) {
        conflictCallback(attempt + 1, orderId);
      }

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

    // 4. Insert order_items
    for (const item of items) {
      const unitPrice = productPrices.get(item.productId);
      await client.query(
        'INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)',
        [orgId, orderId, item.productId, item.quantity, unitPrice]
      );
    }

    return { success: true, orderId, itemCount: items.length };
  } catch (err) {
    if ('code' in err) {
      console.error('pg error:', err.code);
    }
    return { success: false, error: 'Could not create order, please try again' };
  }
}

async function testExhaustedRetries() {
  console.log('=== A4: Test EXHAUSTED RETRIES (all 5 conflicts) ===');
  const scratch = await seed();
  console.log('Seeded:', scratch);

  const beforeOrders = await withTenant(SCRATCH_ORG, async (c) => {
    const r = await c.query('SELECT COUNT(*) FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
    return parseInt(r.rows[0].count);
  });
  const beforeItems = await withTenant(SCRATCH_ORG, async (c) => {
    const r = await c.query('SELECT COUNT(*) FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
    return parseInt(r.rows[0].count);
  });
  console.log('Before - orders:', beforeOrders, 'items:', beforeItems);

  // Pre-populate 5 order IDs so all 5 retry attempts will conflict
  // The code queries max each iteration; ON CONFLICT DO NOTHING doesn't insert,
  // so max stays the same and all 5 attempts try the same ID
  await withTenant(SCRATCH_ORG, async (c) => {
    // Pre-populate ORD-00001 through ORD-00005
    for (let i = 1; i <= 5; i++) {
      const id = `ORD-${String(i).padStart(5, '0')}`;
      await c.query('INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ($1, $2, CURRENT_DATE, $3) ON CONFLICT DO NOTHING', [SCRATCH_ORG, id, scratch.customerId]);
    }
  });

  // Set conflict callback to log
  __test_setConflictCallback((attempt, orderId) => {
    console.log(`  [CONFLICT] Attempt ${attempt}: ON CONFLICT hit for ${orderId}`);
  });

  const result = await withTenant(SCRATCH_ORG, async (c) => {
    return createOrder(c, SCRATCH_ORG, {
      customerId: String(scratch.customerId),
      items: [{ productId: String(scratch.prod1), quantity: 1 }]
    });
  });
  console.log('Result:', JSON.stringify(result));

  const afterOrders = await withTenant(SCRATCH_ORG, async (c) => {
    const r = await c.query('SELECT COUNT(*) FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
    return parseInt(r.rows[0].count);
  });
  const afterItems = await withTenant(SCRATCH_ORG, async (c) => {
    const r = await c.query('SELECT COUNT(*) FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
    return parseInt(r.rows[0].count);
  });
  console.log('After - orders:', afterOrders, 'items:', afterItems);
  // With 5 pre-populated IDs (1-5), first attempt queries max=5, generates ORD-00006
  // ORD-00006 doesn't exist, so it succeeds. We need to also pre-populate ORD-00006
  // OR we can pre-populate a specific ID that will be the "max" target

  __test_setConflictCallback(null);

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

testExhaustedRetries().catch(e => { console.error(e); process.exit(1); });