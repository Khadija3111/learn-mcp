import { Client } from "pg";

interface Env {
  HYPERDRIVE: { connectionString: string };
}

/**
 * forTenant: opens a single pg Client, begins a transaction, sets app.tenant_id,
 * runs the callback, commits, rolls back on error, closes the client.
 * The callback must NOT run BEGIN/COMMIT/ROLLBACK itself.
 */
export async function forTenant(env: Env, orgId: string, fn: (client: Client) => Promise<any>): Promise<any> {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });

  // Handle connection errors
  client.on('error', (err) => {
    // Log only the code and message, never the connection string or full error object.
    console.error('pg client error', {
      code: (err as { code?: string }).code ?? 'unknown',
      message: err.message,
    });
  });

  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    // Rollback in its own try/catch so it can't mask the original error
    try {
      await client.query('ROLLBACK');
    } catch (rbErr) {
      console.error('ROLLBACK failed');
    }
    throw err;
  } finally {
    try {
      await client.end();
    } catch (e) {
      // ignore
    }
  }
}

// --- describe_schema ---
export async function getSchemaInfo(client: Client) {
  // Join table_constraints with key_column_usage to get constraint columns
  const publicTables = await client.query(`
    SELECT c.table_name, c.column_name, c.data_type, c.is_nullable
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
    ORDER BY c.table_name, c.ordinal_position
  `);

  const publicKeys = await client.query(`
    SELECT tc.table_name, tc.constraint_type, kcu.column_name, tc.constraint_name
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON kcu.constraint_catalog = tc.constraint_catalog
     AND kcu.constraint_schema = tc.constraint_schema
     AND kcu.constraint_name = tc.constraint_name
    WHERE tc.table_schema = 'public'
    ORDER BY tc.table_name, tc.constraint_name
  `);

  const stagingTables = await client.query(`
    SELECT c.table_name, c.column_name, c.data_type, c.is_nullable
    FROM information_schema.columns c
    WHERE c.table_schema = 'staging'
    ORDER BY c.table_name, c.ordinal_position
  `);

  const stagingKeys = await client.query(`
    SELECT tc.table_name, tc.constraint_type, kcu.column_name, tc.constraint_name
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON kcu.constraint_catalog = tc.constraint_catalog
     AND kcu.constraint_schema = tc.constraint_schema
     AND kcu.constraint_name = tc.constraint_name
    WHERE tc.table_schema = 'staging'
    ORDER BY tc.table_name, tc.constraint_name
  `);

  return {
    public: { tables: publicTables.rows, keys: publicKeys.rows },
    staging: { tables: stagingTables.rows, keys: stagingKeys.rows }
  };
}

// --- answer_business_question queries ---

export async function getMonthlyRevenue(client: Client, orgId: string, year: number, limit: number) {
  const result = await client.query(`
    SELECT
      TO_CHAR(o.order_date, 'YYYY-MM') AS month,
      SUM(oi.unit_price * oi.quantity)::text AS revenue
    FROM public.order_items oi
    JOIN public.orders o
      ON o.org_id = oi.org_id
     AND o.order_id = oi.order_id
    WHERE EXTRACT(YEAR FROM o.order_date) = $1
      AND oi.org_id = $2
    GROUP BY TO_CHAR(o.order_date, 'YYYY-MM')
    ORDER BY month
    LIMIT $3;
  `, [year, orgId, limit]);
  return result.rows;
}

export async function getTopProducts(client: Client, orgId: string, limit: number) {
  const result = await client.query(`
    SELECT p.name::text AS product_name, SUM(oi.quantity)::text AS total_quantity
    FROM public.order_items oi
    JOIN public.products p
      ON p.org_id = oi.org_id
     AND p.product_id = oi.product_id
    WHERE oi.org_id = $1
    GROUP BY p.name
    ORDER BY SUM(oi.quantity) DESC
    LIMIT $2;
  `, [orgId, limit]);
  return result.rows;
}

export async function getBestCustomers(client: Client, orgId: string, limit: number) {
  const result = await client.query(`
    SELECT c.name::text, c.email::text, COUNT(DISTINCT o.order_id)::text AS order_count
    FROM public.orders o
    JOIN public.customers c
      ON c.org_id = o.org_id
     AND c.customer_id = o.customer_id
    WHERE c.org_id = $1
    GROUP BY c.name, c.email
    ORDER BY COUNT(DISTINCT o.order_id) DESC
    LIMIT $2;
  `, [orgId, limit]);
  return result.rows;
}

export async function getRevenueByCategory(client: Client, orgId: string, limit: number) {
  const result = await client.query(`
    SELECT c.name::text AS category, SUM(oi.unit_price * oi.quantity)::text AS revenue
    FROM public.order_items oi
    JOIN public.products p
      ON p.org_id = oi.org_id
     AND p.product_id = oi.product_id
    JOIN public.categories c
      ON c.org_id = p.org_id
     AND c.category_id = p.category_id
    WHERE p.org_id = $1
    GROUP BY c.name
    ORDER BY SUM(oi.unit_price * oi.quantity) DESC
    LIMIT $2;
  `, [orgId, limit]);
  return result.rows;
}

export async function getRevenueByCity(client: Client, orgId: string, limit: number) {
  const result = await client.query(`
    SELECT c.city::text, SUM(oi.unit_price * oi.quantity)::text AS revenue
    FROM public.order_items oi
    JOIN public.orders o
      ON o.org_id = oi.org_id
     AND o.order_id = oi.order_id
    JOIN public.customers c
      ON c.org_id = o.org_id
     AND c.customer_id = o.customer_id
    WHERE c.org_id = $1
    GROUP BY c.city
    ORDER BY SUM(oi.unit_price * oi.quantity) DESC
    LIMIT $2;
  `, [orgId, limit]);
  return result.rows;
}

export async function getAverageOrderValue(client: Client, orgId: string) {
  const result = await client.query(`
    SELECT AVG(sub.total)::text AS average_order_value
    FROM (
      SELECT SUM(oi.unit_price * oi.quantity) AS total
      FROM public.order_items oi
      JOIN public.orders o
        ON o.org_id = oi.org_id
       AND o.order_id = oi.order_id
      WHERE o.org_id = $1
      GROUP BY o.order_id
    ) sub;
  `, [orgId]);
  return result.rows;
}

export async function getOrdersPerMonth(client: Client, orgId: string, limit: number) {
  const result = await client.query(`
    SELECT TO_CHAR(order_date, 'YYYY-MM') AS month, COUNT(*)::text AS order_count
    FROM public.orders
    WHERE org_id = $1
    GROUP BY TO_CHAR(order_date, 'YYYY-MM')
    ORDER BY month
    LIMIT $2;
  `, [orgId, limit]);
  return result.rows;
}

export async function getNewCustomersPerMonth(client: Client, orgId: string, limit: number) {
  // First order per customer, then group by month of that first order
  const result = await client.query(`
    SELECT TO_CHAR(first_order, 'YYYY-MM') AS month, COUNT(*)::text AS new_customers
    FROM (
      SELECT customer_id, MIN(order_date) AS first_order
      FROM public.orders
      WHERE org_id = $1
      GROUP BY customer_id
    ) first_orders
    GROUP BY TO_CHAR(first_order, 'YYYY-MM')
    ORDER BY month
    LIMIT $2;
  `, [orgId, limit]);
  return result.rows;
}

export async function getRepeatCustomers(client: Client, orgId: string) {
  const result = await client.query(`
    SELECT COUNT(*)::text AS repeat_customers
    FROM (
      SELECT customer_id
      FROM public.orders
      WHERE org_id = $1
      GROUP BY customer_id
      HAVING COUNT(*) > 1
    ) rc;
  `, [orgId]);
  return result.rows;
}

export async function getPricePaidVsListPrice(client: Client, orgId: string, limit: number) {
  const result = await client.query(`
    SELECT oi.product_id::text,
      p.list_price::text AS list_price,
      oi.unit_price::text AS price_paid,
      (oi.unit_price - p.list_price)::text AS difference
    FROM public.order_items oi
    JOIN public.products p
      ON p.org_id = oi.org_id
     AND p.product_id = oi.product_id
    WHERE p.org_id = $1
    LIMIT $2;
  `, [orgId, limit]);
  return result.rows;
}

// --- compare_designs queries ---

export async function compareCustomerCities(client: Client, orgId: string) {
  const flat = await client.query(`
    SELECT customer_email::text, STRING_AGG(DISTINCT customer_city::text, ', ')::text AS cities
    FROM staging.flat_sales
    WHERE org_id = $1
    GROUP BY customer_email
  `, [orgId]);

  const normalized = await client.query(`
    SELECT email::text, city::text AS city
    FROM public.customers
    WHERE org_id = $1
  `, [orgId]);

  return { flat: flat.rows, normalized: normalized.rows };
}

export async function compareTotalRevenue(client: Client, orgId: string) {
  const flat = await client.query(`
    SELECT SUM(unit_price * quantity)::text AS flat_revenue
    FROM staging.flat_sales
    WHERE org_id = $1
  `, [orgId]);

  const normalized = await client.query(`
    SELECT SUM(unit_price * quantity)::text AS normalized_revenue
    FROM public.order_items
    WHERE org_id = $1
  `, [orgId]);

  return { flat: flat.rows, normalized: normalized.rows };
}

export async function listCustomers(client: Client, orgId: string) {
  const result = await client.query(
    `SELECT customer_id::text, name::text, email::text FROM public.customers WHERE org_id = $1 ORDER BY name`,
    [orgId]
  );
  return result.rows;
}

export async function listProducts(client: Client, orgId: string) {
  const result = await client.query(
    `SELECT product_id::text, name::text, list_price::text FROM public.products WHERE org_id = $1 ORDER BY name`,
    [orgId]
  );
  return result.rows;
}

export async function compareProductNameVariants(client: Client, orgId: string) {
  const flat = await client.query(`
    SELECT product_name::text, COUNT(*)::text AS occurrences
    FROM staging.flat_sales
    WHERE org_id = $1
    GROUP BY product_name
    HAVING COUNT(*) > 1
  `, [orgId]);

  const normalized = await client.query(`
    SELECT p.name::text AS product_name, COUNT(*)::text AS occurrences
    FROM public.order_items oi
    JOIN public.products p
      ON p.org_id = oi.org_id
     AND p.product_id = oi.product_id
    WHERE oi.org_id = $1
    GROUP BY p.name
    HAVING COUNT(*) > 1
  `, [orgId]);

  return { flat: flat.rows, normalized: normalized.rows };
}