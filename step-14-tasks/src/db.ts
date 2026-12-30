import { Client } from 'pg';
import { z } from 'zod';

const CreateOrderInputSchema = z.object({
  customerId: z.string(),
  items: z.array(z.object({
    productId: z.string(),
    quantity: z.number().int().min(1).max(1000)
  })).min(1).max(20)
});

export type CreateOrderInput = z.infer<typeof CreateOrderInputSchema>;

export interface CreateOrderResult {
  success: boolean;
  orderId?: string;
  itemCount?: number;
  error?: string;
}

// Use the generic error message for all not-found cases (missing or other-org)
// so the MCP tool returns the same message byte-identically
const NOT_FOUND_ERROR = 'Customer or product not found. Check the id and try again';

// Debug hook for test visibility
let conflictCallback: ((attempt: number, orderId: string) => void) | null = null;
export function __test_setConflictCallback(cb: ((attempt: number, orderId: string) => void) | null) {
  conflictCallback = cb;
}

function sanitizeError(err: Error): string {
  // Log only the error code for debugging
  if ('code' in err) {
    console.error('pg error:', (err as any).code);
  } else {
    console.error('non-pg error');
  }
  return 'Could not create order, please try again';
}

/**
 * runCreateOrder: runs createOrder inside forTenant but catches errors OUTSIDE
 * the transaction. The try/catch goes OUTSIDE forTenant: try { return await forTenant(...) }
 * catch { log only the pg code or a fixed string; return the generic isError result }.
 * This prevents forTenant from running COMMIT when createOrder rethrows.
 * Returns the MCP tool-compatible response: { content, isError }.
 */
export async function runCreateOrder(
  env: { HYPERDRIVE: { connectionString: string } },
  orgId: string,
  input: CreateOrderInput
): Promise<{ content: [{ type: "text"; text: string; }]; isError: boolean }> {
  try {
    // forTenant handles BEGIN, set_config('app.tenant_id', $1, true), COMMIT/ROLLBACK internally.
    // The callback must NOT run BEGIN/COMMIT/ROLLBACK itself.
    const result = await forTenant(env, orgId, async (client) => {
      return createOrder(client, orgId, input);
    });
    if (result.success) {
      return { content: [{ type: "text", text: `Order ${result.orderId} created with ${result.itemCount} item(s)` }], isError: false };
    }
    return { content: [{ type: "text", text: result.error || 'Unknown error' }], isError: true };
  } catch (err) {
    // Error thrown from inside forTenant — forTenant already rolled back.
    // Log only the error code or a fixed string, never raw err.message or SQL.
    const pgErr = err as { code?: string } | Error;
    if (pgErr && typeof pgErr === 'object' && 'code' in pgErr) {
      console.error('pg error:', pgErr.code);
    } else {
      console.error('non-pg error');
    }
    // Return generic error for SQL/JS errors (not NOT_FOUND_ERROR)
    return { content: [{ type: "text", text: sanitizeError(err as Error) }], isError: true };
  }
}

/**
 * createOrder: the actual createOrder logic that uses a pg Client directly.
 * This is the same function that was previously named createOrder, but now
 * lives at module level so runCreateOrder can call it inside forTenant while
 * the outer runCreateOrder catches any rethrown error.
 */
export async function createOrder(client: Client, orgId: string, input: CreateOrderInput): Promise<CreateOrderResult> {
  // Validate input with zod - return specific error per problem
  const parsed = CreateOrderInputSchema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues;
    for (const issue of issues) {
      const path = issue.path.join('.');
      if (path === 'customerId') {
        return { success: false, error: 'customerId is required' };
      }
      if (path.startsWith('items') && path.endsWith('quantity')) {
        return { success: false, error: 'quantity must be 1..1000' };
      }
      if (path.startsWith('items') && path.endsWith('productId')) {
        return { success: false, error: 'productId is required' };
      }
      if (path === 'items') {
        if (issue.code === 'too_small') {
          return { success: false, error: 'items must have at least 1 element' };
        }
        if (issue.code === 'too_big') {
          return { success: false, error: 'items must have at most 20 elements' };
        }
      }
    }
    return { success: false, error: 'Invalid input' };
  }

  const { customerId, items } = parsed.data;

  // Check for duplicate productIds in the request
  const productIds = items.map(i => i.productId);
  if (new Set(productIds).size !== productIds.length) {
    return { success: false, error: 'Duplicate product_id in items' };
  }

  try {
    // 1. Verify customer belongs to this org (same error whether missing or other org)
    const cust = await client.query(
      'SELECT customer_id FROM public.customers WHERE org_id = $1 AND customer_id = $2',
      [orgId, customerId]
    );
    if (cust.rows.length === 0) {
      return { success: false, error: NOT_FOUND_ERROR };
    }

    // 2. Verify all products exist and belong to this org, collect prices
    const productPrices = new Map<string, string>();
    for (const item of items) {
      const prod = await client.query(
        'SELECT product_id, list_price FROM public.products WHERE org_id = $1 AND product_id = $2',
        [orgId, item.productId]
      );
      if (prod.rows.length === 0) {
        return { success: false, error: NOT_FOUND_ERROR };
      }
      productPrices.set(item.productId, prod.rows[0].list_price);
    }

    // 3. Generate collision-safe order_id with ON CONFLICT retry
    let orderId: string;
    for (let attempt = 0; attempt < 5; attempt++) {
      // Find max numeric suffix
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

      // Try to insert with ON CONFLICT DO NOTHING
      const insertOrder = await client.query(
        'INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ($1, $2, CURRENT_DATE, $3) ON CONFLICT (org_id, order_id) DO NOTHING RETURNING order_id',
        [orgId, orderId, customerId]
      );

      if (insertOrder.rows.length > 0) {
        break; // Success
      }
      // Conflict hit - notify debug callback
      if (conflictCallback) conflictCallback(attempt + 1, orderId);
      if (attempt === 4) {
        throw new Error('Could not create order, please try again');
      }
    }

    // 4. Insert order_items with copied unit_price
    for (const item of items) {
      const unitPrice = productPrices.get(item.productId)!;
      await client.query(
        'INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)',
        [orgId, orderId!, item.productId, item.quantity, unitPrice]
      );
    }

    return { success: true, orderId: orderId!, itemCount: items.length };
  } catch (err) {
    // Log sanitized error, then rethrow so outer runCreateOrder catches it
    const pgErr = err as { code?: string } | Error;
    if (pgErr && typeof pgErr === 'object' && 'code' in pgErr) {
      console.error('pg error:', pgErr.code);
    } else {
      console.error('non-pg error');
    }
    throw err;
  }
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

interface Env {
  HYPERDRIVE: { connectionString: string };
}