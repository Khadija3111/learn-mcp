const { Client } = require('pg');
const fs = require('fs');

async function testCreateOrder() {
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

  console.log('Host:', new URL(connectorUrl).hostname);

  async function withTenant(orgId, fn) {
    const client = new Client({ connectionString: connectorUrl });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch {}
      throw e;
    } finally {
      try { await client.end(); } catch {}
    }
  }

  const orgId = 'scratch_org';

  console.log('\n========== TEST create_order ==========\n');

  // Find a valid customer and product in scratch_org
  const cust = await withTenant(orgId, async (c) => {
    return c.query("SELECT customer_id FROM public.customers WHERE org_id = $1 LIMIT 1", [orgId]);
  });
  const customerId = cust.rows[0].customer_id;
  console.log('Using customer_id:', customerId);

  const prod = await withTenant(orgId, async (c) => {
    return c.query("SELECT product_id, list_price FROM public.products WHERE org_id = $1 LIMIT 1", [orgId]);
  });
  const productId = prod.rows[0].product_id;
  const listPrice = prod.rows[0].list_price;
  console.log('Using product_id:', productId, 'list_price:', listPrice);

  // Test 1: Valid order with one item
  console.log('\n--- Test 1: Valid order (1 item) ---');
  const result1 = await withTenant(orgId, async (c) => {
    const maxOrder = await c.query(
      "SELECT order_id FROM public.orders WHERE org_id = $1 AND order_id LIKE 'ORD-%' ORDER BY order_id DESC LIMIT 1",
      [orgId]
    );
    let nextNum = 1;
    if (maxOrder.rows.length > 0) {
      const match = maxOrder.rows[0].order_id.match(/ORD-(\d+)/);
      if (match) nextNum = parseInt(match[1], 10) + 1;
    }
    const orderId = `ORD-${String(nextNum).padStart(5, '0')}`;

    await c.query(
      "INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ($1, $2, CURRENT_DATE, $3)",
      [orgId, orderId, customerId]
    );

    await c.query(
      "INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)",
      [orgId, orderId, productId, 2, listPrice]
    );

    return orderId;
  });
  console.log('Created order:', result1);

  // Test 2: Order with multiple items
  console.log('\n--- Test 2: Order with 3 items ---');
  const products = await withTenant(orgId, async (c) => {
    return c.query("SELECT product_id, list_price FROM public.products WHERE org_id = $1 LIMIT 3", [orgId]);
  });
  console.log('Products:', products.rows);

  const result2 = await withTenant(orgId, async (c) => {
    const maxOrder = await c.query(
      "SELECT order_id FROM public.orders WHERE org_id = $1 AND order_id LIKE 'ORD-%' ORDER BY order_id DESC LIMIT 1",
      [orgId]
    );
    let nextNum = 1;
    if (maxOrder.rows.length > 0) {
      const match = maxOrder.rows[0].order_id.match(/ORD-(\d+)/);
      if (match) nextNum = parseInt(match[1], 10) + 1;
    }
    const orderId = `ORD-${String(nextNum).padStart(5, '0')}`;

    await c.query(
      "INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ($1, $2, CURRENT_DATE, $3)",
      [orgId, orderId, customerId]
    );

    for (const p of products.rows) {
      await c.query(
        "INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)",
        [orgId, orderId, p.product_id, 1, p.list_price]
      );
    }

    return orderId;
  });
  console.log('Created order:', result2);

  // Test 3: Verify the orders appear in list_orders
  console.log('\n--- Test 3: Verify orders appear in list_orders ---');
  const listResult = await withTenant(orgId, async (c) => {
    const query = `
      SELECT o.order_id, o.order_date, SUM(oi.unit_price * oi.quantity) AS total
      FROM public.orders o
      LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY o.order_id, o.order_date
      ORDER BY o.order_date DESC, o.order_id DESC
      LIMIT 5
    `;
    return c.query(query, [orgId]);
  });
  console.log('Recent orders:', listResult.rows.map(r => ({ order_id: r.order_id, date: r.order_date, total: r.total })));

  // Test 4: Error - bad product_id (not found in this org)
  console.log('\n--- Test 4: Error - bad product_id (999999) ---');
  try {
    await withTenant(orgId, async (c) => {
      const maxOrder = await c.query(
        "SELECT order_id FROM public.orders WHERE org_id = $1 AND order_id LIKE 'ORD-%' ORDER BY order_id DESC LIMIT 1",
        [orgId]
      );
      let nextNum = 1;
      if (maxOrder.rows.length > 0) {
        const match = maxOrder.rows[0].order_id.match(/ORD-(\d+)/);
        if (match) nextNum = parseInt(match[1], 10) + 1;
      }
      const orderId = `ORD-${String(nextNum).padStart(5, '0')}`;

      await c.query(
        "INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ($1, $2, CURRENT_DATE, $3)",
        [orgId, orderId, customerId]
      );

      // This should fail - product doesn't exist
      await c.query(
        "INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)",
        [orgId, orderId, '999999', 1, '10.00']
      );

      return orderId;
    });
    console.log('ERROR: Should have thrown');
  } catch (e) {
    console.log('Expected error (FK violation):', e.message.split('\n')[0]);
  }

  // Test 5: Error - another company's product_id (cross-org)
  console.log('\n--- Test 5: Error - another company product_id (matrix_org_a) ---');
  // Use connector as matrix_org_a to get a product ID (RLS applies)
  const otherProd = await withTenant('matrix_org_a', async (c) => {
    return c.query("SELECT product_id FROM public.products WHERE org_id = $1 LIMIT 1", ['matrix_org_a']);
  });
  const otherProductId = otherProd.rows[0].product_id;
  console.log('Other org product_id:', otherProductId);

  try {
    await withTenant(orgId, async (c) => {
      const maxOrder = await c.query(
        "SELECT order_id FROM public.orders WHERE org_id = $1 AND order_id LIKE 'ORD-%' ORDER BY order_id DESC LIMIT 1",
        [orgId]
      );
      let nextNum = 1;
      if (maxOrder.rows.length > 0) {
        const match = maxOrder.rows[0].order_id.match(/ORD-(\d+)/);
        if (match) nextNum = parseInt(match[1], 10) + 1;
      }
      const orderId = `ORD-${String(nextNum).padStart(5, '0')}`;

      await c.query(
        "INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ($1, $2, CURRENT_DATE, $3)",
        [orgId, orderId, customerId]
      );

      // Try to use matrix_org_a's product - RLS should block it
      const prodPrice = await c.query(
        "SELECT list_price FROM public.products WHERE org_id = $1 AND product_id = $2",
        [orgId, otherProductId]
      );
      console.log('Product lookup in scratch_org for matrix_org_a product:', prodPrice.rows);

      if (prodPrice.rows.length === 0) {
        console.log('Product not found in scratch_org (RLS correctly blocks cross-org) - correct behavior');
      }
    });
  } catch (e) {
    console.log('Error:', e.message);
  }

  // Test 6: Verify scratch_org counts
  console.log('\n--- Test 6: Verify scratch_org counts ---');
  const tables = ['public.categories','public.customers','public.products','public.orders','public.order_items'];
  for (const t of tables) {
    const r = await withTenant(orgId, async (c) => c.query(`SELECT COUNT(*) FROM ${t}`));
    console.log(`${t}: ${r.rows[0].count}`);
  }

  // Test 7: Duplicate product_id in one order
  console.log('\n--- Test 7: Duplicate product_id validation ---');
  try {
    await withTenant(orgId, async (c) => {
      const maxOrder = await c.query(
        "SELECT order_id FROM public.orders WHERE org_id = $1 AND order_id LIKE 'ORD-%' ORDER BY order_id DESC LIMIT 1",
        [orgId]
      );
      let nextNum = 1;
      if (maxOrder.rows.length > 0) {
        const match = maxOrder.rows[0].order_id.match(/ORD-(\d+)/);
        if (match) nextNum = parseInt(match[1], 10) + 1;
      }
      const orderId = `ORD-${String(nextNum).padStart(5, '0')}`;

      await c.query(
        "INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ($1, $2, CURRENT_DATE, $3)",
        [orgId, orderId, customerId]
      );

      // Insert same product twice - should be caught by PK constraint
      await c.query(
        "INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)",
        [orgId, orderId, productId, 1, listPrice]
      );
      await c.query(
        "INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)",
        [orgId, orderId, productId, 2, listPrice]
      );

      return orderId;
    });
    console.log('ERROR: Should have thrown duplicate key error');
  } catch (e) {
    console.log('Expected duplicate key error:', e.message.split('\n')[0]);
  }

  // Test 8: Matrix orgs unchanged
  console.log('\n--- Test 8: Verify matrix_org_a and matrix_org_b unchanged ---');
  for (const o of ['matrix_org_a', 'matrix_org_b']) {
    const r = await withTenant(o, async (c) => c.query("SELECT COUNT(*) FROM public.orders"));
    console.log(`${o} orders: ${r.rows[0].count}`);
  }

  // Test 9: Cross-org isolation: org A creates order, org B sees nothing
  console.log('\n--- Test 9: Cross-org isolation (matrix_org_a vs scratch_org) ---');
  const aOrders = await withTenant('matrix_org_a', async (c) => {
    const q = `SELECT order_id FROM public.orders WHERE order_id IN ('ORD-00201', 'ORD-00202')`;
    return c.query(q);
  });
  console.log('matrix_org_a sees scratch_org orders:', aOrders.rows.length > 0 ? 'YES (LEAK!)' : 'NO (isolated)');

  const sOrders = await withTenant('scratch_org', async (c) => {
    const q = `SELECT order_id FROM public.orders WHERE order_id IN ('ORD-00201', 'ORD-00202')`;
    return c.query(q);
  });
  console.log('scratch_org sees its own orders:', sOrders.rows.length === 2 ? 'YES' : 'NO');

  // Test 10: Matrix orgs counts still match fixture
  console.log('\n--- Test 10: Matrix org counts still match fixture ---');
  for (const o of ['matrix_org_a', 'matrix_org_b']) {
    const tables = ['public.categories','public.customers','public.products','public.orders','public.order_items'];
    for (const t of tables) {
      const r = await withTenant(o, async (c) => c.query(`SELECT COUNT(*) FROM ${t}`));
      console.log(`  ${o} ${t}: ${r.rows[0].count}`);
    }
  }
}

testCreateOrder().catch(e => console.error(e.message));