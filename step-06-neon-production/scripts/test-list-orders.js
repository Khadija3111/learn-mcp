const { Client } = require('pg');
const fs = require('fs');

async function testListOrders() {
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

  const client = new Client({ connectionString: connectorUrl });
  await client.connect();

  async function forTenant(orgId, fn) {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  }

  const orgId = 'demo';

  console.log('\n========== TEST list_orders ==========\n');

  // Test 1: First page, no filters
  console.log('--- Test 1: First page (default limit 20) ---');
  let result = await forTenant(orgId, async (c) => {
    const query = `
      SELECT o.order_id, o.order_date, o.customer_id, c.name AS customer_name, c.email AS customer_email,
        SUM(oi.unit_price * oi.quantity) AS total
      FROM public.orders o
      JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY o.order_id, o.order_date, o.customer_id, c.name, c.email
      ORDER BY o.order_date DESC, o.order_id DESC
      LIMIT $2
    `;
    const r = await c.query(query, [orgId, 21]); // 20 + 1
    const rows = r.rows;
    const hasMore = rows.length > 20;
    if (hasMore) rows.pop();
    let nextCursor;
    if (hasMore && rows.length > 0) {
      const last = rows[rows.length - 1];
      // order_date is DATE type; store as YYYY-MM-DD for cursor comparison
      const orderDate = last.order_date instanceof Date ? last.order_date.toISOString().split('T')[0] : String(last.order_date).split('T')[0];
      nextCursor = Buffer.from(JSON.stringify({ order_date: orderDate, order_id: last.order_id })).toString('base64');
    }
    return { rows, hasMore, nextCursor };
  });
  console.log('Rows returned:', result.rows.length);
  console.log('hasMore:', result.hasMore);
  console.log('nextCursor:', result.nextCursor);
  if (result.rows.length > 0) {
    console.log('First row:', { order_id: result.rows[0].order_id, order_date: result.rows[0].order_date, total: result.rows[0].total });
    console.log('Last row:', { order_id: result.rows[result.rows.length - 1].order_id, order_date: result.rows[result.rows.length - 1].order_date, total: result.rows[result.rows.length - 1].total });
  }

  // Test 2: Second page using cursor
  console.log('\n--- Test 2: Second page using cursor ---');
  if (result.nextCursor) {
    result = await forTenant(orgId, async (c) => {
      const decoded = JSON.parse(Buffer.from(result.nextCursor, 'base64').toString());
      const query = `
        SELECT o.order_id, o.order_date, o.customer_id, c.name AS customer_name, c.email AS customer_email,
          SUM(oi.unit_price * oi.quantity) AS total
        FROM public.orders o
        JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
        LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1
          AND (o.order_date < $2 OR (o.order_date = $2 AND o.order_id < $3))
        GROUP BY o.order_id, o.order_date, o.customer_id, c.name, c.email
        ORDER BY o.order_date DESC, o.order_id DESC
        LIMIT $4
      `;
      const r = await c.query(query, [orgId, decoded.order_date, decoded.order_id, 21]);
      const rows = r.rows;
      const hasMore = rows.length > 20;
      if (hasMore) rows.pop();
      let nextCursor;
      if (hasMore && rows.length > 0) {
        const last = rows[rows.length - 1];
        // order_date is DATE type; store as YYYY-MM-DD for cursor comparison
        const orderDate = last.order_date instanceof Date ? last.order_date.toISOString().split('T')[0] : String(last.order_date).split('T')[0];
        nextCursor = Buffer.from(JSON.stringify({ order_date: orderDate, order_id: last.order_id })).toString('base64');
      }
      return { rows, hasMore, nextCursor };
    });
    console.log('Rows returned:', result.rows.length);
    console.log('hasMore:', result.hasMore);
    console.log('nextCursor:', result.nextCursor);
    if (result.rows.length > 0) {
      console.log('First row:', { order_id: result.rows[0].order_id, order_date: result.rows[0].order_date, total: result.rows[0].total });
      console.log('Last row:', { order_id: result.rows[result.rows.length - 1].order_id, order_date: result.rows[result.rows.length - 1].order_date, total: result.rows[result.rows.length - 1].total });
    }
  }

  // Test 3: Filter by date range
  console.log('\n--- Test 3: Filter dateFrom=2024-06-01 dateTo=2024-06-30 ---');
  result = await forTenant(orgId, async (c) => {
    const query = `
      SELECT o.order_id, o.order_date, o.customer_id, c.name AS customer_name, c.email AS customer_email,
        SUM(oi.unit_price * oi.quantity) AS total
      FROM public.orders o
      JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1 AND o.order_date >= $2 AND o.order_date <= $3
      GROUP BY o.order_id, o.order_date, o.customer_id, c.name, c.email
      ORDER BY o.order_date DESC, o.order_id DESC
      LIMIT $4
    `;
    const r = await c.query(query, [orgId, '2024-06-01', '2024-06-30', 21]);
    return r.rows;
  });
  console.log('Rows returned:', result.length);
  if (result.length > 0) console.log('First:', result[0].order_id, result[0].order_date);

  // Test 4: Filter by customerId
  console.log('\n--- Test 4: Filter customerId=1 ---');
  result = await forTenant(orgId, async (c) => {
    const query = `
      SELECT o.order_id, o.order_date, o.customer_id, c.name AS customer_name, c.email AS customer_email,
        SUM(oi.unit_price * oi.quantity) AS total
      FROM public.orders o
      JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1 AND o.customer_id = $2
      GROUP BY o.order_id, o.order_date, o.customer_id, c.name, c.email
      ORDER BY o.order_date DESC, o.order_id DESC
      LIMIT $3
    `;
    const r = await c.query(query, [orgId, 1, 21]);
    return r.rows;
  });
  console.log('Rows returned:', result.length);
  if (result.length > 0) console.log('First:', result[0].order_id, result[0].order_date);

  // Test 5: Filter by productId
  console.log('\n--- Test 5: Filter productId=1 ---');
  result = await forTenant(orgId, async (c) => {
    const query = `
      SELECT o.order_id, o.order_date, o.customer_id, c.name AS customer_name, c.email AS customer_email,
        SUM(oi.unit_price * oi.quantity) AS total
      FROM public.orders o
      JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
        AND EXISTS (
          SELECT 1 FROM public.order_items oi2
          WHERE oi2.org_id = o.org_id AND oi2.order_id = o.order_id AND oi2.product_id = $2
        )
      GROUP BY o.order_id, o.order_date, o.customer_id, c.name, c.email
      ORDER BY o.order_date DESC, o.order_id DESC
      LIMIT $3
    `;
    const r = await c.query(query, [orgId, 1, 21]);
    return r.rows;
  });
  console.log('Rows returned:', result.length);
  if (result.length > 0) console.log('First:', result[0].order_id, result[0].order_date);

  // Test 6: Verify pagination covers all 200 orders without gaps/duplicates (using fixed query with subquery totals)
  console.log('\n--- Test 6: Full pagination check (count all pages, full query) ---');
  let allOrderIds = new Set();
  let cursor = null;
  let pageNum = 0;
  const LIMIT = 20;
  while (true) {
    pageNum++;
    const r = await forTenant(orgId, async (c) => {
      let where = "WHERE o.org_id = $1";
      const params = [orgId];
      let paramIndex = 2;

      if (cursor) {
        const decoded = JSON.parse(Buffer.from(cursor, 'base64').toString());
        // Compare (order_date, order_id) tuples directly - no timezone casting
        // Cursor points to the LAST row we returned, so use < for strictly after
        where += ` AND (o.order_date, o.order_id) < ($${paramIndex}::date, $${paramIndex + 1})`;
        params.push(decoded.order_date, decoded.order_id);
        paramIndex += 2;
      }

      const fetchLimit = LIMIT + 1;
      params.push(fetchLimit);
      const query = `
        SELECT o.order_id, o.order_date
        FROM public.orders o
        JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
        LEFT JOIN (
          SELECT org_id, order_id, SUM(unit_price * quantity) AS total
          FROM public.order_items
          GROUP BY org_id, order_id
        ) oi_totals ON oi_totals.org_id = o.org_id AND oi_totals.order_id = o.order_id
        ${where}
        ORDER BY o.order_date DESC, o.order_id DESC
        LIMIT $${paramIndex}
      `;
      const result = await c.query(query, params);
      const rows = result.rows;
      const hasMore = rows.length > LIMIT;
      // Cursor points to the (LIMIT+1)th row (index LIMIT), which becomes first row of next page
      let nextCursor;
      if (hasMore && rows.length > 0) {
        const cursorRow = rows[LIMIT]; // The (limit+1)th row we fetched
        const orderDate = cursorRow.order_date instanceof Date ? cursorRow.order_date.toISOString().split('T')[0] : String(cursorRow.order_date).split('T')[0];
        nextCursor = Buffer.from(JSON.stringify({ order_date: orderDate, order_id: cursorRow.order_id })).toString('base64');
      }
      if (hasMore) rows.pop(); // Remove the extra row
      return { rows: rows.map(r => r.order_id), hasMore, nextCursor };
    });
    console.log(`  Page ${pageNum}: ${r.rows.length} orders`);
    for (const id of r.rows) {
      if (allOrderIds.has(id)) console.log(`  DUPLICATE: ${id}`);
      allOrderIds.add(id);
    }
    if (!r.hasMore) break;
    cursor = r.nextCursor;
  }
  console.log('Total unique orders:', allOrderIds.size);

  await client.end();
}

testListOrders().catch(e => console.error(e.message));