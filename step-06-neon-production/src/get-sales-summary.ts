import { Client } from 'pg';
import { forTenant } from './db';

export interface SalesSummaryData {
  month?: string;
  product?: string;
  customer?: string;
  total: string;
}

export interface SalesSummaryResult {
  groupBy: string;
  data: SalesSummaryData[];
  error?: string;
}

function sanitizeError(err: Error): string {
  if ('code' in err) {
    console.error('pg error:', (err as any).code);
  } else {
    console.error('non-pg error');
  }
  return 'Could not get sales summary, please try again';
}

function validateDate(dateStr: string): boolean {
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  // Use Date to validate actual calendar date (handles Feb 30, leap years, etc.)
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

export async function getSalesSummary(
  client: Client,
  orgId: string,
  groupBy: 'month' | 'product' | 'customer',
  dateFrom?: string,
  dateTo?: string,
  limit?: number
): Promise<SalesSummaryResult> {
  // Validate groupBy against fixed allowlist
  const allowedGroupBy = ['month', 'product', 'customer'] as const;
  if (!allowedGroupBy.includes(groupBy)) {
    return { groupBy, data: [], error: 'Invalid group by, use month, product or customer' };
  }

  // Validate dateFrom
  if (dateFrom && !validateDate(dateFrom)) {
    return { groupBy, data: [], error: 'Invalid date, use YYYY-MM-DD' };
  }

  // Validate dateTo
  if (dateTo && !validateDate(dateTo)) {
    return { groupBy, data: [], error: 'Invalid date, use YYYY-MM-DD' };
  }

  // Validate dateFrom <= dateTo
  if (dateFrom && dateTo && dateFrom > dateTo) {
    return { groupBy, data: [], error: 'dateFrom must not be after dateTo' };
  }

  const limitNum = limit ?? 20;
  const params: any[] = [orgId];
  let paramIndex = 2;

  let where = "WHERE o.org_id = $1";
  if (dateFrom) {
    where += ` AND o.order_date >= $${paramIndex++}`;
    params.push(dateFrom);
  }
  if (dateTo) {
    where += ` AND o.order_date <= $${paramIndex++}`;
    params.push(dateTo);
  }

  let query: string;
  try {
    if (groupBy === 'month') {
      query = `
        SELECT month, total::text AS total
        FROM (
          SELECT TO_CHAR(o.order_date, 'YYYY-MM') AS month,
            ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2) AS total
          FROM public.orders o
          JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          ${where}
          GROUP BY TO_CHAR(o.order_date, 'YYYY-MM')
        ) sub
        ORDER BY month DESC
        LIMIT $${paramIndex}
      `;
    } else if (groupBy === 'product') {
      query = `
        SELECT product, total::text AS total
        FROM (
          SELECT p.name AS product,
            ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2) AS total
          FROM public.order_items oi
          JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
          ${where}
          GROUP BY p.name
        ) sub
        ORDER BY sub.total DESC, product DESC
        LIMIT $${paramIndex}
      `;
    } else { // customer
      query = `
        SELECT customer, total::text AS total
        FROM (
          SELECT c.name AS customer, c.email,
            ROUND(SUM(oi.unit_price * oi.quantity)::numeric, 2) AS total
          FROM public.order_items oi
          JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
          JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
          ${where}
          GROUP BY c.name, c.email
        ) sub
        ORDER BY sub.total DESC, customer DESC
        LIMIT $${paramIndex}
      `;
    }

    params.push(limitNum);
    const result = await client.query(query, params);
    return { groupBy, data: result.rows };
  } catch (err) {
    // Sanitize all errors - return error result with generic message
    const pgErr = err as { code?: string } | Error;
    if (pgErr && typeof pgErr === 'object' && 'code' in pgErr) {
      console.error('pg error:', pgErr.code);
    } else {
      console.error('non-pg error');
    }
    return { groupBy, data: [], error: 'Could not get sales summary, please try again' };
  }
}