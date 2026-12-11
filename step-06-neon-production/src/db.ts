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
    console.error('pg client error:', err.message);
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
      console.error('ROLLBACK failed:', rbErr instanceof Error ? rbErr.message : String(rbErr));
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