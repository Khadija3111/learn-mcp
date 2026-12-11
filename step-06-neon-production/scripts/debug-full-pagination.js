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

const client = new Client({ connectionString: connectorUrl });

async function main() {
  await client.connect();
  await client.query('BEGIN');
  await client.query("SELECT set_config('app.tenant_id', 'demo', true)");

  let allOrderIds = new Set();
  let cursor = null;
  let pageNum = 0;

  while (true) {
    pageNum++;
    const decoded = cursor ? JSON.parse(Buffer.from(cursor, 'base64').toString()) : null;

    let where = "WHERE o.org_id = $1";
    const params = ['demo'];
    let paramIndex = 2;

    if (decoded) {
      where += ` AND (o.order_date < $${paramIndex}::date OR (o.order_date = $${paramIndex}::date AND o.order_id < $${paramIndex + 1}))`;
      params.push(decoded.order_date, decoded.order_id);
      paramIndex += 2;
    }

    params.push(21);
    const query = `
      SELECT o.order_id, o.order_date
      FROM public.orders o
      JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      ${where}
      GROUP BY o.order_id, o.order_date, o.customer_id, c.name, c.email
      ORDER BY o.order_date DESC, o.order_id DESC
      LIMIT $${paramIndex}
    `;
    const result = await client.query(query, params);
    const rows = result.rows;
    const hasMore = rows.length > 20;
    if (hasMore) rows.pop();
    let nextCursor;
    if (hasMore && rows.length > 0) {
      const last = rows[rows.length - 1];
      const orderDate = last.order_date instanceof Date ? last.order_date.toISOString().split('T')[0] : String(last.order_date).split('T')[0];
      nextCursor = Buffer.from(JSON.stringify({ order_date: orderDate, order_id: last.order_id })).toString('base64');
    }

    console.log(`Page ${pageNum}: ${rows.length} orders, hasMore=${hasMore}`);
    if (rows.length > 0) {
      console.log('  First:', rows[0].order_id, rows[0].order_date);
      console.log('  Last:', rows[rows.length - 1].order_id, rows[rows.length - 1].order_date);
    }

    for (const row of rows) {
      if (allOrderIds.has(row.order_id)) console.log('  DUPLICATE:', row.order_id);
      allOrderIds.add(row.order_id);
    }
    if (!hasMore) break;
    cursor = nextCursor;
  }
  console.log('Total unique orders:', allOrderIds.size);

  await client.query('COMMIT');
  await client.end();
}

main().catch(e => console.error(e.message));