import { Client } from 'pg';
import { forTenant } from './db';

export interface ListOrdersParams {
  dateFrom?: string;
  dateTo?: string;
  customerId?: string;
  productId?: string;
  cursor?: string;
  limit: number;
}

export interface OrderRow {
  order_id: string;
  order_date: string;
  customer_id: number;
  customer_name: string;
  customer_email: string;
  total: string;
}

export interface ListOrdersResult {
  data: OrderRow[];
  hasMore: boolean;
  nextCursor: string | undefined;
}

export async function listOrders(
  client: Client,
  orgId: string,
  params: ListOrdersParams
): Promise<ListOrdersResult> {
  const { dateFrom, dateTo, customerId, productId, cursor, limit } = params;

  let where = "WHERE o.org_id = $1";
  const queryParams: any[] = [orgId];
  let paramIndex = 2;

  if (dateFrom) {
    where += ` AND o.order_date >= $${paramIndex++}`;
    queryParams.push(dateFrom);
  }
  if (dateTo) {
    where += ` AND o.order_date <= $${paramIndex++}`;
    queryParams.push(dateTo);
  }
  if (customerId) {
    where += ` AND o.customer_id = $${paramIndex++}`;
    queryParams.push(customerId);
  }
  if (productId) {
    where += ` AND EXISTS (
      SELECT 1 FROM public.order_items oi
      WHERE oi.org_id = o.org_id AND oi.order_id = o.order_id AND oi.product_id = $${paramIndex}
    )`;
    queryParams.push(productId);
  }

  if (cursor) {
    try {
      const decoded = JSON.parse(Buffer.from(cursor, 'base64').toString());
      if (!decoded.order_date || !decoded.order_id) throw new Error('Invalid cursor');
      where += ` AND (o.order_date, o.order_id) < ($${paramIndex}::date, $${paramIndex + 1})`;
      queryParams.push(decoded.order_date, decoded.order_id);
      paramIndex += 2;
    } catch {
      throw new Error('Invalid cursor: must be base64-encoded JSON with order_date (YYYY-MM-DD) and order_id');
    }
  }

  const fetchLimit = limit + 1;
  queryParams.push(fetchLimit);

  const query = `
    SELECT
      o.order_id,
      o.order_date::text AS order_date,
      o.customer_id,
      c.name AS customer_name,
      c.email AS customer_email,
      COALESCE(oi_totals.total, 0) AS total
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

  const result = await client.query(query, queryParams);
  const rows = result.rows;
  const hasMore = rows.length > limit;

  let nextCursor: string | undefined;
  if (hasMore && rows.length > 0) {
    // Use the LAST RETURNED row (index limit-1) for cursor
    const cursorRow = rows[limit - 1];
    nextCursor = Buffer.from(JSON.stringify({ order_date: cursorRow.order_date, order_id: cursorRow.order_id })).toString('base64');
  }

  if (hasMore) rows.pop();

  return {
    data: rows as OrderRow[],
    hasMore,
    nextCursor
  };
}