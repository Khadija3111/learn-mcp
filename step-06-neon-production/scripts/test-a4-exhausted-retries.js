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
const connectorUrl = `postgresql://step06_connector:${password}@ep-billowing-breeze-bedjgiz3.c-9.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require`;

const SCRATCH_ORG = 'scratch_org_c';

// Inline createOrder function with conflict callback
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
      return { success: false, error: 'Not found' };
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

// Mock client for exhausted retries test
class MockClient {
  constructor() {
    this.queryCount = 0;
    this.insertOrderItemsAttempted = false;
  }

  async query(sql, params) {
    this.queryCount++;
    console.log(`  [QUERY ${this.queryCount}] ${sql.substring(0, 80)}...`);

    // Customer lookup
    if (sql.includes('SELECT customer_id FROM public.customers')) {
      return { rows: [{ customer_id: params[1] }], rowCount: 1 };
    }
    // Product lookup
    if (sql.includes('SELECT product_id, list_price FROM public.products')) {
      return { rows: [{ product_id: params[1], list_price: '99.99' }], rowCount: 1 };
    }
    // Max order lookup
    if (sql.includes('SELECT order_id FROM public.orders') && sql.includes('ORDER BY order_id DESC LIMIT 1')) {
      return { rows: [{ order_id: 'ORD-00005' }], rowCount: 1 };
    }
    // INSERT orders - always return zero rows (conflict)
    if (sql.includes('INSERT INTO public.orders') && sql.includes('RETURNING order_id')) {
      return { rows: [], rowCount: 0 };
    }
    // INSERT order_items - track if attempted
    if (sql.includes('INSERT INTO public.order_items')) {
      this.insertOrderItemsAttempted = true;
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }
  on() {}
  async connect() {}
  async end() {}
}

async function testA4() {
  console.log('=== A4: Exhausted retries with mock client ===');
  const mockClient = new MockClient();

  let conflictCount = 0;
  __test_setConflictCallback((attempt, orderId) => {
    conflictCount++;
    console.log(`  [CONFLICT] Attempt ${attempt}: ON CONFLICT hit for ${orderId}`);
  });

  const input = {
    customerId: '1',
    items: [{ productId: '1', quantity: 1 }]
  };

  const result = await createOrder(mockClient, SCRATCH_ORG, input);
  console.log('Result:', JSON.stringify(result));
  console.log('Conflict callback count:', conflictCount);
  console.log('INSERT order_items attempted:', mockClient.insertOrderItemsAttempted);

  __test_setConflictCallback(null);
}

testA4().catch(e => { console.error(e); process.exit(1); });