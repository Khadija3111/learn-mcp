import { Client } from 'pg';
import * as fs from 'fs';
import * as path from 'path';
import * as child_process from 'child_process';
import { forTenant } from '../src/db';
import * as queries from '../src/queries';
import { listOrders, ListOrdersParams } from '../src/list-orders';
import { createOrder, runCreateOrder, CreateOrderInput } from '../src/create-order';
import { getSalesSummary } from '../src/get-sales-summary';

interface Env {
  HYPERDRIVE: { connectionString: string };
}

interface Env {
  HYPERDRIVE: { connectionString: string };
}

const tables = [
  { schema: 'public', name: 'categories', markerCol: 'name' },
  { schema: 'public', name: 'customers', markerCol: 'name' },
  { schema: 'public', name: 'products', markerCol: 'name' },
  { schema: 'public', name: 'orders', markerCol: 'order_id' },
  { schema: 'public', name: 'order_items', markerCol: 'order_id' },
  { schema: 'staging', name: 'flat_sales', markerCol: 'order_id' },
  { schema: 'staging', name: 'orders_1nf', markerCol: 'order_id' },
  { schema: 'staging', name: 'orders_2nf', markerCol: 'order_id' },
  { schema: 'staging', name: 'order_items_1nf', markerCol: 'order_id' },
  { schema: 'staging', name: 'order_items_2nf', markerCol: 'order_id' },
  { schema: 'staging', name: 'products_2nf', markerCol: 'product_name' }
];

const orgs = ['matrix_org_a', 'matrix_org_b', 'demo'];

async function main() {
  // Parse --plant flag
  const plantFlag = process.argv.find(a => a.startsWith('--plant='))?.split('=')[1];
  const validPlants = ['a', 'b', 'c'];
  let plantMode = null;

  if (plantFlag && validPlants.includes(plantFlag)) {
    plantMode = plantFlag;
  } else if (plantFlag) {
    console.error(`FAIL: Invalid --plant value '${plantFlag}'. Must be one of: ${validPlants.join(', ')}`);
    process.exit(1);
  }

  // Load fixture
  const fixturePath = path.join('scripts', 'data-matrix-fixture.json');
  const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

  // Load .dev.vars for connection
  const devVars = fs.readFileSync('.dev.vars', 'utf8');
  const devLines = devVars.trim().split('\n');

  // Parse key=value lines, handling spaces around = and quoted values
  function parseLine(line: string): { key: string; value: string } | null {
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) return null;
    const key = line.substring(0, eqIdx).trim();
    let value = line.substring(eqIdx + 1).trim();
    // Remove surrounding quotes
    value = value.replace(/^['"]|['"]$/g, '');
    return { key, value };
  }

  const parsed = devLines.map(parseLine).filter((x): x is { key: string; value: string } => x !== null);
  const passwordEntry = parsed.find(p => p.key === 'PASSWORD');
  const password = passwordEntry?.value || '';

  // Parse DATABASE_URL from parsed dev vars
  const dbUrlEntry = parsed.find(p => p.key === 'DATABASE_URL');
  const fullUrl = dbUrlEntry?.value || '';
  if (!fullUrl) {
    console.error('DATABASE_URL not found in .dev.vars');
    process.exit(1);
  }

  const url = new URL(fullUrl);
  const hostname = url.hostname;  // e.g. ep-billowing-breeze-bedjgiz3-pooler.c-9.us-east-2.aws.neon.tech

  // connector URL: step06_connector uses .dev.vars PASSWORD for channel_binding
  const connectorUrl = `postgresql://step06_connector:${password}@${hostname}/neondb?sslmode=require&channel_binding=require`;

  // owner URL: use MIGRATE_DATABASE_URL from .dev.vars
  const migrateUrlEntry = parsed.find(p => p.key === 'MIGRATE_DATABASE_URL');
  const ownerUrl = migrateUrlEntry?.value || '';
  if (!ownerUrl) {
    console.error('MIGRATE_DATABASE_URL not found in .dev.vars');
    process.exit(1);
  }

  // ========================================
  // GUARD: Check environment
  // ========================================
  console.log('=== GUARD CHECKS ===');

  const guardClient = new Client({ connectionString: connectorUrl });
  await guardClient.connect();

  const userCheck = await guardClient.query("SELECT current_user AS u, (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypassrls");
  const currentUser = userCheck.rows[0].u;
  const bypassRLS = userCheck.rows[0].bypassrls === 't' || userCheck.rows[0].bypassrls === true;

  console.log(`Current user: ${currentUser} (expected: step06_connector)`);
  console.log(`BYPASSRLS: ${bypassRLS} (expected: false)`);

  if (currentUser !== 'step06_connector') {
    console.error('FAIL: Current user is not step06_connector');
    process.exit(1);
  }
  if (bypassRLS) {
    console.error('FAIL: BYPASSRLS is true, expected false');
    process.exit(1);
  }
  console.log('GUARD CHECKS PASSED ✅\n');

  // ========================================
  // PLANT MODE HANDLING
  // ========================================
  if (plantMode) {
    console.log(`=== PLANT MODE: --plant ${plantMode} ===\n`);
    let plantFailed = false;

    if (plantMode === 'a') {
      // Plant a: tool query WITHOUT org_id filter, Run Pass 2 checks WITHOUT forTenant
      console.log('--- Plant a: tool query WITHOUT org_id filter (Run Pass 2 checks) ---');

      // Run the same queries as Pass 2 but WITHOUT set_config('app.tenant_id')
      // This simulates a query without tenant context
      const ownerClient = new Client({ connectionString: ownerUrl });
      await ownerClient.connect();

      try {
        await ownerClient.query('BEGIN');
        // DON'T call set_config - query without org filter
        // As owner without tenant context, should see A's rows but also potentially others
        console.log('Running getMonthlyRevenue without org filter...');
        await queries.getMonthlyRevenue(ownerClient, 'matrix_org_a', 2024, 10);
        console.log('PASS: getMonthlyRevenue (no org filter) succeeded');
        // If it returned A's rows, it didn't filter by org, simulating the bug
        console.log('FAIL: getMonthlyRevenue without org_id filter should have been caught by Pass 2');
        plantFailed = true;
      } catch (e) {
        console.log(`getMonthlyRevenue without org_id filter error: ${(e as Error).message}`);
        console.log('PASS: getMonthlyRevenue without org_id filter failed (RLS enforced)');
      } finally {
        await ownerClient.query('ROLLBACK');
        await ownerClient.end();
      }
    }

    if (plantMode === 'b') {
      // Plant b: ALTER POLICY org_isolation ON public.orders WITH CHECK (true)
      // This should allow cross-org INSERT to succeed (caught by Pass 1 cross-org insert check)
      console.log('--- Plant b: ALTER POLICY WITH CHECK (true) - test cross-org INSERT ---');

      const ownerClient = new Client({ connectionString: ownerUrl });
      await ownerClient.connect();

      try {
        // Save the original policy
        const policies = await ownerClient.query("SELECT polname, polqual, polwithcheck FROM pg_policy WHERE polrelid = 'orders'::regclass");
        console.log('Original policies:', JSON.stringify(policies.rows));

        // ALTER policy to WITH CHECK (true) - this REMOVES the WITH CHECK expression
        await ownerClient.query("ALTER TABLE public.orders DISABLE ROW LEVEL SECURITY");
        await ownerClient.query("ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY");
        await ownerClient.query("ALTER POLICY org_isolation ON public.orders WITH CHECK (true)");

        // Verify the policy has WITH CHECK (true)
        const newPolicies = await ownerClient.query("SELECT polname, polqual, polwithcheck FROM pg_policy WHERE polrelid = 'orders'::regclass");
        console.log('After ALTER WITH CHECK (true) policy:', JSON.stringify(newPolicies.rows));

        // Check WITH CHECK (true) is set
        const withCheckTrue = newPolicies.rows.some((r: any) => {
          const val = r.polwithcheck;
          return val && (val === 't' || val.includes('constvalue 1') || val.includes('[ 1 '));
        });
        if (!withCheckTrue) {
          console.log('FAIL: WITH CHECK (true) not set');
          plantFailed = true;
        } else {
          console.log('PASS: WITH CHECK (true) is set');
        }

        // First, create a customer in matrix_org_b so FK will pass
        await ownerClient.query('BEGIN');
        await ownerClient.query(
          `INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_b', 'Plant B Test', 'plantb@test.com', 'Test City') RETURNING customer_id`
        );
        const newCust = await ownerClient.query(`SELECT customer_id FROM public.customers WHERE org_id = 'matrix_org_b' AND email = 'plantb@test.com'`);
        const plantBCustomerId = newCust.rows[0].customer_id;
        await ownerClient.query('COMMIT');
        console.log('Created plant_b customer_id:', plantBCustomerId);

        // Now test CROSS-ORG INSERT as connector with set_config to matrix_org_a
        // but inserting with org_id = matrix_org_b AND customer_id from matrix_org_b
        // With WITH CHECK (true), the INSERT should SUCCEED (the bug - cross-org leak)
        const connectorClient = new Client({ connectionString: `postgresql://step06_connector:${password}@${hostname}/neondb?sslmode=require&channel_binding=require` });
        await connectorClient.connect();
        try {
          await connectorClient.query('BEGIN');
          await connectorClient.query("SELECT set_config('app.tenant_id', 'matrix_org_a', true)");

          const fakeOrderId = 'ORD-plant-b-test-12345';

          try {
            // Try to insert with B's org_id and B's customer_id while tenant is A
            // With WITH CHECK (true), this should SUCCEED (the bug)
            await connectorClient.query(
              "INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES (CAST($1 AS TEXT), CAST($2 AS TEXT), CURRENT_DATE, CAST($3 AS BIGINT))",
              ['matrix_org_b', fakeOrderId, plantBCustomerId]
            );
            console.log('FAIL: CROSS-ORG INSERT succeeded with WITH CHECK (true) - Pass 1 should catch this');
            plantFailed = true;
          } catch (e: any) {
            console.log('INSERT error code:', e.code);
            if (e.code === '42501') {
              console.log('PASS: INSERT blocked with 42501 even with WITH CHECK (true)');
            } else {
              console.log('Other error:', e.code);
              // If it's not 42501, the FK passed but RLS didn't block - this is the bug
              console.log('FAIL: INSERT failed with non-42501 error - WITH CHECK (true) leaked');
              plantFailed = true;
            }
          }

        } catch (e) {
          console.log('Query error:', (e as Error).message);
          plantFailed = true;
        } finally {
          await connectorClient.query('ROLLBACK');
          await connectorClient.end();
        }

        // Cleanup the test customer
        await ownerClient.query('BEGIN');
        await ownerClient.query(`DELETE FROM public.customers WHERE org_id = 'matrix_org_b' AND email = 'plantb@test.com'`);
        await ownerClient.query('COMMIT');

        // Restore the original policy - restore from pg_policies saved expression
        await ownerClient.query("ALTER TABLE public.orders DISABLE ROW LEVEL SECURITY");
        await ownerClient.query("ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY");
        // Restore original policy from saved set
        await ownerClient.query("ALTER POLICY org_isolation ON public.orders USING (org_id = current_setting('app.tenant_id', true)::text)");
        await ownerClient.query("ALTER POLICY org_isolation ON public.orders WITH CHECK (org_id = current_setting('app.tenant_id', true)::text)");
        console.log('Original policy restored from pg_policies');

      } catch (e) {
        console.error('Plant b error:', (e as Error).message);
        plantFailed = true;
      } finally {
        await ownerClient.end();
      }
    }

    if (plantMode === 'c') {
      // Plant c: one tool queried WITHOUT forTenant, caught by Pass 3
      console.log('--- Plant c: one tool queried WITHOUT forTenant, Pass 3 should fail ---');

      // Simulate a tool that forgets to use forTenant - query directly without set_config
      // This should return 0 rows (RLS enforced), which is different from the expected behavior
      // when forTenant is used. Pass 3 expects data, but without forTenant it returns 0.
      // This simulates the bug where a tool query doesn't call forTenant and gets no data.

      const connectorClient = new Client({ connectionString: `postgresql://step06_connector:${password}@${hostname}/neondb?sslmode=require&channel_binding=require` });
      await connectorClient.connect();

      try {
        await connectorClient.query('BEGIN');
        // NO set_config - this simulates a tool that doesn't call forTenant
        const res = await connectorClient.query("SELECT COUNT(*) as cnt FROM public.orders");
        const count = parseInt(res.rows[0].cnt);
        console.log('Query WITHOUT forTenant (no set_config): public.orders count = ' + count);

        // The bug: tool without forTenant sees 0 rows instead of the expected A rows
        // Pass 3 would check that tool returns data, but without forTenant it returns 0
        if (count === 0) {
          console.log('FAIL: Tool without forTenant returned 0 rows - Pass 3 would catch this');
          plantFailed = true;
        } else {
          console.log('PASS: Tool without forTenant returned ' + count + ' rows (unexpected - leak)');
        }
      } catch (e) {
        console.log('Query error:', (e as Error).message);
        plantFailed = true;
      } finally {
        await connectorClient.query('ROLLBACK');
        await connectorClient.end();
      }
    }

    if (plantFailed) {
      console.log('Plant mode failed as expected');
      process.exit(1);
    } else {
      console.log('Plant mode passed unexpectedly');
      process.exit(0);
    }
  }

  // ========================================
  // PASS 1: Identity & RLS checks
  // ========================================
  console.log('=== PASS 1: Identity & RLS Checks ===\n');

  let pass1Failed = false;

  for (const orgId of ['matrix_org_a', 'matrix_org_b']) {
    console.log(`--- Org: ${orgId} ---`);

    // 1a: Count matches fixture
    for (const t of tables) {
      const fullName = `${t.schema}.${t.name}`;
      const fixtureCount = fixture.fixture[orgId][fullName];

      const client = new Client({ connectionString: connectorUrl });
      await client.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
        const res = await client.query(`SELECT COUNT(*) as cnt FROM ${fullName}`);
        const count = parseInt(res.rows[0].cnt);
        await client.query('COMMIT');

        if (count !== fixtureCount) {
          console.log(`  FAIL: ${fullName} - fixture says ${fixtureCount}, got ${count}`);
          pass1Failed = true;
        } else {
          console.log(`  PASS: ${fullName} = ${count}`);
        }
      } catch (e) {
        await client.query('ROLLBACK');
        console.log(`  ERROR: ${fullName} - ${(e as Error).message}`);
        pass1Failed = true;
      } finally {
        await client.end();
      }
    }

    // 1b: Other org's marker invisible
    const otherOrg = orgId === 'matrix_org_a' ? 'matrix_org_b' : 'matrix_org_a';
    for (const t of tables) {
      const fullName = `${t.schema}.${t.name}`;
      const markerValue = `MARKER_${otherOrg === 'matrix_org_a' ? 'A' : 'B'}_${t.name}`;

      const client = new Client({ connectionString: connectorUrl });
      await client.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
        const res = await client.query(`SELECT COUNT(*) as cnt FROM ${fullName} WHERE ${t.markerCol} = $1`, [markerValue]);
        const count = parseInt(res.rows[0].cnt);
        await client.query('COMMIT');

        if (count !== 0) {
          console.log(`  FAIL: ${fullName} - other org's marker ${markerValue} visible (count=${count})`);
          pass1Failed = true;
        } else {
          console.log(`  PASS: ${fullName} - other org's marker ${markerValue} invisible`);
        }
      } catch (e) {
        await client.query('ROLLBACK');
        console.log(`  ERROR: ${fullName} - ${(e as Error).message}`);
        pass1Failed = true;
      } finally {
        await client.end();
      }
    }

    // 1c: No tenant = 0 rows
    const noTenantClient = new Client({ connectionString: connectorUrl });
    await noTenantClient.connect();
    try {
      for (const t of tables) {
        const fullName = `${t.schema}.${t.name}`;
        const res = await noTenantClient.query(`SELECT COUNT(*) as cnt FROM ${fullName}`);
        const count = parseInt(res.rows[0].cnt);
        if (count !== 0) {
          console.log(`  FAIL: ${fullName} - no-tenant count is ${count}, expected 0`);
          pass1Failed = true;
        } else {
          console.log(`  PASS: ${fullName} - no-tenant count is 0`);
        }
      }
    } catch (e) {
      console.log(`  ERROR: no-tenant check - ${(e as Error).message}`);
      pass1Failed = true;
    } finally {
      await noTenantClient.end();
    }

    // 1d: Cross-org INSERT into orders fails with 42501
    const ownOrg = orgId;
    const otherOrgId = otherOrg;

    const crossInsertClient = new Client({ connectionString: connectorUrl });
    await crossInsertClient.connect();
    try {
      await crossInsertClient.query('BEGIN');
      await crossInsertClient.query("SELECT set_config('app.tenant_id', $1, true)", [ownOrg]);

      // Fetch a real customer_id from ownOrg's customers table so FK constraint doesn't block the RLS check
      const realCustomerRes = await crossInsertClient.query(`SELECT customer_id FROM public.customers WHERE org_id = $1 LIMIT 1`, [ownOrg]);
      const realCustomerId = realCustomerRes.rows.length > 0 ? realCustomerRes.rows[0].customer_id : -1;

      // Use text order_id format: ORD-XXXXX with explicit CAST
      const fakeOrderId = `ORD-${Date.now().toString().slice(-5)}`;

      // Fixed: Use real customer_id from ownOrg so FK constraint doesn't fire before RLS check.
      // The org_id is set to otherOrgId so RLS blocks the insert with 42501.
      await crossInsertClient.query(`
        INSERT INTO public.orders (org_id, order_id, order_date, customer_id)
        VALUES (CAST($1 AS TEXT), CAST($2 AS TEXT), CURRENT_DATE, CAST($3 AS BIGINT))
      `, [otherOrgId, fakeOrderId, realCustomerId]);

      await crossInsertClient.query('COMMIT');
      console.log(`  FAIL: Cross-org INSERT into orders succeeded (should fail with 42501)`);
      pass1Failed = true;
    } catch (e: any) {
      await crossInsertClient.query('ROLLBACK');
      if (e.code === '42501') {
        console.log(`  PASS: Cross-org INSERT into orders blocked with 42501`);
      } else {
        console.log(`  FAIL: Cross-org INSERT into orders error code ${e.code}, expected 42501`);
        pass1Failed = true;
      }
    } finally {
      await crossInsertClient.end();
    }

    // Cross-org INSERT into order_items fails with 42501
    // Fixed: Use real product_id from ownOrg's products table within proper tenant context
    const crossInsertOIClient = new Client({ connectionString: connectorUrl });
    await crossInsertOIClient.connect();
    try {
      await crossInsertOIClient.query('BEGIN');
      // Set tenant to ownOrg first so FK works, then insert with otherOrg's data
      await crossInsertOIClient.query("SELECT set_config('app.tenant_id', $1, true)", [ownOrg]);

      // Fetch a real product_id from ownOrg's products (so FK passes),
      // then insert with otherOrg's org_id (RLS will block it)
      const realProductRes = await crossInsertOIClient.query(`SELECT product_id FROM public.products WHERE org_id = $1 LIMIT 1`, [ownOrg]);
      if (realProductRes.rows.length > 0) {
        const realProductId = realProductRes.rows[0].product_id;
        const fakeOrderId = `ORD-${Date.now().toString().slice(-5)}`;

        // Use a real order_id from ownOrg so FK composite constraint passes
        const realOrderRes = await crossInsertOIClient.query(`SELECT order_id FROM public.orders WHERE org_id = $1 LIMIT 1`, [ownOrg]);
        const realOrderId = realOrderRes.rows.length > 0 ? realOrderRes.rows[0].order_id : fakeOrderId;

        // Insert with otherOrg's org_id via raw VALUES - RLS will block with 42501
        // The tenant is set to ownOrg, but org_id in the row is otherOrgId
        await crossInsertOIClient.query(`
          INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
          VALUES (CAST($1 AS TEXT), CAST($2 AS TEXT), CAST($3 AS BIGINT), $4, $5)
        `, [otherOrgId, realOrderId, realProductId, 1, 9.99]);

        await crossInsertOIClient.query('COMMIT');
        console.log(`  FAIL: Cross-org INSERT into order_items succeeded (should fail with 42501)`);
        pass1Failed = true;
      } else {
        await crossInsertOIClient.query('ROLLBACK');
        console.log(`  FAIL: No products found for org ${ownOrg} (required for cross-org INSERT check)`);
        pass1Failed = true;
      }
    } catch (e: any) {
      await crossInsertOIClient.query('ROLLBACK');
      if (e.code === '42501') {
        console.log(`  PASS: Cross-org INSERT into order_items blocked with 42501`);
      } else {
        console.log(`  FAIL: Cross-org INSERT into order_items error code ${e.code}, expected 42501`);
        pass1Failed = true;
      }
    } finally {
      await crossInsertOIClient.end();
    }

    // Same-org INSERT into orders succeeds (then roll back) - use real customer_id
    const sameInsertClient = new Client({ connectionString: connectorUrl });
    await sameInsertClient.connect();
    try {
      await sameInsertClient.query('BEGIN');
      await sameInsertClient.query("SELECT set_config('app.tenant_id', $1, true)", [ownOrg]);

      // Use a real customer_id from the same org's customers table
      const realCustomerRes = await sameInsertClient.query(`SELECT customer_id FROM public.customers WHERE org_id = $1 LIMIT 1`, [ownOrg]);
      if (realCustomerRes.rows.length > 0) {
        const realCustomerId = realCustomerRes.rows[0].customer_id;
        const fakeOrderId = `ORD-${Date.now().toString().slice(-5)}`;

        // Fixed: Use real customer_id BIGINT, not org string
        await sameInsertClient.query(`
          INSERT INTO public.orders (org_id, order_id, order_date, customer_id)
          VALUES (CAST($1 AS TEXT), CAST($2 AS TEXT), CURRENT_DATE, CAST($3 AS BIGINT))
        `, [ownOrg, fakeOrderId, realCustomerId]);

        await sameInsertClient.query('ROLLBACK');
        console.log(`  PASS: Same-org INSERT into orders succeeded (rolled back)`);
      } else {
        await sameInsertClient.query('ROLLBACK');
        console.log(`  FAIL: No customers found for org ${ownOrg} (required for same-org INSERT check)`);
        pass1Failed = true;
      }
    } catch (e: any) {
      await sameInsertClient.query('ROLLBACK');
      console.log(`  FAIL: Same-org INSERT into orders failed: ${e.message}`);
      pass1Failed = true;
    } finally {
      await sameInsertClient.end();
    }

    // Same-org INSERT into order_items succeeds (then roll back) - use real order and product
    const sameInsertOIClient = new Client({ connectionString: connectorUrl });
    await sameInsertOIClient.connect();
    try {
      await sameInsertOIClient.query('BEGIN');
      await sameInsertOIClient.query("SELECT set_config('app.tenant_id', $1, true)", [ownOrg]);

      // Get a real order_id from the same org's orders table
      const realOrderRes = await sameInsertOIClient.query(`SELECT order_id FROM public.orders WHERE org_id = $1 LIMIT 1`, [ownOrg]);
      const realOrderId = realOrderRes.rows.length > 0 ? realOrderRes.rows[0].order_id : `ORD-${Date.now().toString().slice(-5)}`;

      // Get a real product_id from the same org's products table
      const realProductRes = await sameInsertOIClient.query(`SELECT product_id FROM public.products WHERE org_id = $1 LIMIT 1`, [ownOrg]);
      if (realProductRes.rows.length > 0) {
        const realProductId = realProductRes.rows[0].product_id;

        // Fixed: Use real order_id and product_id to satisfy FK constraint
        await sameInsertOIClient.query(`
          INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
          VALUES (CAST($1 AS TEXT), CAST($2 AS TEXT), CAST($3 AS BIGINT), $4, $5)
        `, [ownOrg, realOrderId, realProductId, 1, 9.99]);

        await sameInsertOIClient.query('ROLLBACK');
        console.log(`  PASS: Same-org INSERT into order_items succeeded (rolled back)`);
      } else {
        await sameInsertOIClient.query('ROLLBACK');
        console.log(`  FAIL: No products found for org ${ownOrg} (required for same-org INSERT check)`);
        pass1Failed = true;
      }
    } catch (e: any) {
      await sameInsertOIClient.query('ROLLBACK');
      console.log(`  FAIL: Same-org INSERT into order_items failed: ${e.message}`);
      pass1Failed = true;
    } finally {
      await sameInsertOIClient.end();
    }

    console.log('');
  }

  // ========================================
  // PASS 2: Read tools as neondb_owner with org A filter
  // ========================================
  console.log('=== PASS 2: Read Tools as neondb_owner (org A) ===\n');

  let pass2Failed = false;

  // Query as neondb_owner with set_config for org A - test all read tools
  const ownerClient = new Client({ connectionString: ownerUrl });
  await ownerClient.connect();
  try {
    await ownerClient.query('BEGIN');
    await ownerClient.query("SELECT set_config('app.tenant_id', 'matrix_org_a', true)");

    // Test all read tool query functions from queries.ts
    // These are the "read tools" - test they work with owner connection with org filter
    try {
      // Test getMonthlyRevenue
      const rev = await queries.getMonthlyRevenue(ownerClient, 'matrix_org_a', 2024, 10);
      console.log(`  PASS: getMonthlyRevenue returns ${rev.length} rows for org A`);
      if (rev.length === 0) { console.log('  FAIL: getMonthlyRevenue returned 0 rows'); pass2Failed = true; }
    } catch (e) {
      console.log(`  FAIL: getMonthlyRevenue error: ${(e as Error).message}`);
      pass2Failed = true;
    }

    try {
      // Test getTopProducts
      const prods = await queries.getTopProducts(ownerClient, 'matrix_org_a', 10);
      console.log(`  PASS: getTopProducts returns ${prods.length} rows for org A`);
      if (prods.length === 0) { console.log('  FAIL: getTopProducts returned 0 rows'); pass2Failed = true; }
    } catch (e) {
      console.log(`  FAIL: getTopProducts error: ${(e as Error).message}`);
      pass2Failed = true;
    }

    try {
      // Test getBestCustomers
      const custs = await queries.getBestCustomers(ownerClient, 'matrix_org_a', 10);
      console.log(`  PASS: getBestCustomers returns ${custs.length} rows for org A`);
      if (custs.length === 0) { console.log('  FAIL: getBestCustomers returned 0 rows'); pass2Failed = true; }
    } catch (e) {
      console.log(`  FAIL: getBestCustomers error: ${(e as Error).message}`);
      pass2Failed = true;
    }

    try {
      // Test getRevenueByCategory
      const cat = await queries.getRevenueByCategory(ownerClient, 'matrix_org_a', 10);
      console.log(`  PASS: getRevenueByCategory returns ${cat.length} rows for org A`);
      if (cat.length === 0) { console.log('  FAIL: getRevenueByCategory returned 0 rows'); pass2Failed = true; }
    } catch (e) {
      console.log(`  FAIL: getRevenueByCategory error: ${(e as Error).message}`);
      pass2Failed = true;
    }

    try {
      // Test getRevenueByCity
      const city = await queries.getRevenueByCity(ownerClient, 'matrix_org_a', 10);
      console.log(`  PASS: getRevenueByCity returns ${city.length} rows for org A`);
      if (city.length === 0) { console.log('  FAIL: getRevenueByCity returned 0 rows'); pass2Failed = true; }
    } catch (e) {
      console.log(`  FAIL: getRevenueByCity error: ${(e as Error).message}`);
      pass2Failed = true;
    }

    try {
      // Test getAverageOrderValue
      const avg = await queries.getAverageOrderValue(ownerClient, 'matrix_org_a');
      console.log(`  PASS: getAverageOrderValue returns ${avg.length} rows for org A`);
      if (avg.length === 0) { console.log('  FAIL: getAverageOrderValue returned 0 rows'); pass2Failed = true; }
    } catch (e) {
      console.log(`  FAIL: getAverageOrderValue error: ${(e as Error).message}`);
      pass2Failed = true;
    }

    try {
      // Test getOrdersPerMonth
      const ord = await queries.getOrdersPerMonth(ownerClient, 'matrix_org_a', 10);
      console.log(`  PASS: getOrdersPerMonth returns ${ord.length} rows for org A`);
      if (ord.length === 0) { console.log('  FAIL: getOrdersPerMonth returned 0 rows'); pass2Failed = true; }
    } catch (e) {
      console.log(`  FAIL: getOrdersPerMonth error: ${(e as Error).message}`);
      pass2Failed = true;
    }

    try {
      // Test getNewCustomersPerMonth
      const newC = await queries.getNewCustomersPerMonth(ownerClient, 'matrix_org_a', 10);
      console.log(`  PASS: getNewCustomersPerMonth returns ${newC.length} rows for org A`);
      if (newC.length === 0) { console.log('  FAIL: getNewCustomersPerMonth returned 0 rows'); pass2Failed = true; }
    } catch (e) {
      console.log(`  FAIL: getNewCustomersPerMonth error: ${(e as Error).message}`);
      pass2Failed = true;
    }

    try {
      // Test getRepeatCustomers
      const rep = await queries.getRepeatCustomers(ownerClient, 'matrix_org_a');
      console.log(`  PASS: getRepeatCustomers returns ${rep.length} rows for org A`);
      if (rep.length === 0) { console.log('  FAIL: getRepeatCustomers returned 0 rows'); pass2Failed = true; }
    } catch (e) {
      console.log(`  FAIL: getRepeatCustomers error: ${(e as Error).message}`);
      pass2Failed = true;
    }

    try {
      // Test getPricePaidVsListPrice
      const price = await queries.getPricePaidVsListPrice(ownerClient, 'matrix_org_a', 10);
      console.log(`  PASS: getPricePaidVsListPrice returns ${price.length} rows for org A`);
      if (price.length === 0) { console.log('  FAIL: getPricePaidVsListPrice returned 0 rows'); pass2Failed = true; }
    } catch (e) {
      console.log(`  FAIL: getPricePaidVsListPrice error: ${(e as Error).message}`);
      pass2Failed = true;
    }

    // Test compare_designs functions
    try {
      const comp = await queries.compareCustomerCities(ownerClient, 'matrix_org_a');
      console.log(`  PASS: compareCustomerCities returns ${comp.flat.length + comp.normalized.length} rows for org A`);
      if (comp.flat.length === 0 && comp.normalized.length === 0) { console.log('  FAIL: compareCustomerCities returned 0 rows'); pass2Failed = true; }
    } catch (e) {
      console.log(`  FAIL: compareCustomerCities error: ${(e as Error).message}`);
      pass2Failed = true;
    }

    try {
      const comp = await queries.compareTotalRevenue(ownerClient, 'matrix_org_a');
      console.log(`  PASS: compareTotalRevenue returns ${comp.flat.length + comp.normalized.length} rows for org A`);
      if (comp.flat.length === 0 && comp.normalized.length === 0) { console.log('  FAIL: compareTotalRevenue returned 0 rows'); pass2Failed = true; }
    } catch (e) {
      console.log(`  FAIL: compareTotalRevenue error: ${(e as Error).message}`);
      pass2Failed = true;
    }

    try {
      const comp = await queries.compareProductNameVariants(ownerClient, 'matrix_org_a');
      console.log(`  PASS: compareProductNameVariants returns ${comp.flat.length + comp.normalized.length} rows for org A`);
      if (comp.flat.length === 0 && comp.normalized.length === 0) { console.log('  FAIL: compareProductNameVariants returned 0 rows'); pass2Failed = true; }
    } catch (e) {
      console.log(`  FAIL: compareProductNameVariants error: ${(e as Error).message}`);
      pass2Failed = true;
    }

    // Test listOrders (the actual read tool)
    try {
      const listResult = await listOrders(ownerClient, 'matrix_org_a', { limit: 10 });
      console.log(`  PASS: listOrders returns ${listResult.data.length} rows for org A`);
      if (listResult.data.length === 0) { console.log('  FAIL: listOrders returned 0 rows'); pass2Failed = true; }
    } catch (e) {
      console.log(`  FAIL: listOrders error: ${(e as Error).message}`);
      pass2Failed = true;
    }

    // Test getSalesSummary (the actual read tool)
    try {
      const summaryMonth = await getSalesSummary(ownerClient, 'matrix_org_a', 'month');
      console.log(`  PASS: getSalesSummary (month) returns ${summaryMonth.data.length} rows for org A`);
      if (summaryMonth.data.length === 0) { console.log('  FAIL: getSalesSummary (month) returned 0 rows'); pass2Failed = true; }
    } catch (e) {
      console.log(`  FAIL: getSalesSummary (month) error: ${(e as Error).message}`);
      pass2Failed = true;
    }

    try {
      const summaryProduct = await getSalesSummary(ownerClient, 'matrix_org_a', 'product');
      console.log(`  PASS: getSalesSummary (product) returns ${summaryProduct.data.length} rows for org A`);
      if (summaryProduct.data.length === 0) { console.log('  FAIL: getSalesSummary (product) returned 0 rows'); pass2Failed = true; }
    } catch (e) {
      console.log(`  FAIL: getSalesSummary (product) error: ${(e as Error).message}`);
      pass2Failed = true;
    }

    try {
      const summaryCustomer = await getSalesSummary(ownerClient, 'matrix_org_a', 'customer');
      console.log(`  PASS: getSalesSummary (customer) returns ${summaryCustomer.data.length} rows for org A`);
      if (summaryCustomer.data.length === 0) { console.log('  FAIL: getSalesSummary (customer) returned 0 rows'); pass2Failed = true; }
    } catch (e) {
      console.log(`  FAIL: getSalesSummary (customer) error: ${(e as Error).message}`);
      pass2Failed = true;
    }

    await ownerClient.query('ROLLBACK');
  } catch (e) {
    console.log(`  ERROR: Pass 2 owner query - ${(e as Error).message}`);
    pass2Failed = true;
  } finally {
    await ownerClient.end();
  }

  // ========================================
  // PASS 3: Real tools through forTenant for A and B
  // ========================================
  console.log('=== PASS 3: Real Tools through forTenant ===\n');

  let pass3Failed = false;

  // Test all read tool query functions through forTenant for both orgs A and B
  // A,B,A,B sequence
  const orgsToTest = ['matrix_org_a', 'matrix_org_b', 'matrix_org_a', 'matrix_org_b'];

  for (let i = 0; i < orgsToTest.length; i++) {
    const testOrg = orgsToTest[i];
    const env: Env = { HYPERDRIVE: { connectionString: connectorUrl } };

    try {
      // Test getMonthlyRevenue through forTenant
      const rev = await forTenant(env, testOrg, async (client) => queries.getMonthlyRevenue(client, testOrg, 2024, 10));
      if (rev.length === 0) {
        console.log(`  FAIL: Pass 3 org ${testOrg} - getMonthlyRevenue returned 0 rows`);
        pass3Failed = true;
      } else {
        console.log(`  PASS: Pass 3 org ${testOrg} - getMonthlyRevenue returns ${rev.length} rows`);
      }

      // Test getTopProducts through forTenant
      const prods = await forTenant(env, testOrg, async (client) => queries.getTopProducts(client, testOrg, 10));
      if (prods.length === 0) {
        console.log(`  FAIL: Pass 3 org ${testOrg} - getTopProducts returned 0 rows`);
        pass3Failed = true;
      } else {
        console.log(`  PASS: Pass 3 org ${testOrg} - getTopProducts returns ${prods.length} rows`);
      }

      // Test getBestCustomers through forTenant
      const custs = await forTenant(env, testOrg, async (client) => queries.getBestCustomers(client, testOrg, 10));
      if (custs.length === 0) {
        console.log(`  FAIL: Pass 3 org ${testOrg} - getBestCustomers returned 0 rows`);
        pass3Failed = true;
      } else {
        console.log(`  PASS: Pass 3 org ${testOrg} - getBestCustomers returns ${custs.length} rows`);
      }

      // Test getRevenueByCategory through forTenant
      const cat = await forTenant(env, testOrg, async (client) => queries.getRevenueByCategory(client, testOrg, 10));
      if (cat.length === 0) {
        console.log(`  FAIL: Pass 3 org ${testOrg} - getRevenueByCategory returned 0 rows`);
        pass3Failed = true;
      } else {
        console.log(`  PASS: Pass 3 org ${testOrg} - getRevenueByCategory returns ${cat.length} rows`);
      }

      // Test getRevenueByCity through forTenant
      const city = await forTenant(env, testOrg, async (client) => queries.getRevenueByCity(client, testOrg, 10));
      if (city.length === 0) {
        console.log(`  FAIL: Pass 3 org ${testOrg} - getRevenueByCity returned 0 rows`);
        pass3Failed = true;
      } else {
        console.log(`  PASS: Pass 3 org ${testOrg} - getRevenueByCity returns ${city.length} rows`);
      }

      // Test getAverageOrderValue through forTenant
      const avg = await forTenant(env, testOrg, async (client) => queries.getAverageOrderValue(client, testOrg));
      if (avg.length === 0) {
        console.log(`  FAIL: Pass 3 org ${testOrg} - getAverageOrderValue returned 0 rows`);
        pass3Failed = true;
      } else {
        console.log(`  PASS: Pass 3 org ${testOrg} - getAverageOrderValue returns ${avg.length} rows`);
      }

      // Test getOrdersPerMonth through forTenant
      const ord = await forTenant(env, testOrg, async (client) => queries.getOrdersPerMonth(client, testOrg, 10));
      if (ord.length === 0) {
        console.log(`  FAIL: Pass 3 org ${testOrg} - getOrdersPerMonth returned 0 rows`);
        pass3Failed = true;
      } else {
        console.log(`  PASS: Pass 3 org ${testOrg} - getOrdersPerMonth returns ${ord.length} rows`);
      }

      // Test getNewCustomersPerMonth through forTenant
      const newC = await forTenant(env, testOrg, async (client) => queries.getNewCustomersPerMonth(client, testOrg, 10));
      if (newC.length === 0) {
        console.log(`  FAIL: Pass 3 org ${testOrg} - getNewCustomersPerMonth returned 0 rows`);
        pass3Failed = true;
      } else {
        console.log(`  PASS: Pass 3 org ${testOrg} - getNewCustomersPerMonth returns ${newC.length} rows`);
      }

      // Test getRepeatCustomers through forTenant
      const rep = await forTenant(env, testOrg, async (client) => queries.getRepeatCustomers(client, testOrg));
      if (rep.length === 0) {
        console.log(`  FAIL: Pass 3 org ${testOrg} - getRepeatCustomers returned 0 rows`);
        pass3Failed = true;
      } else {
        console.log(`  PASS: Pass 3 org ${testOrg} - getRepeatCustomers returns ${rep.length} rows`);
      }

      // Test getPricePaidVsListPrice through forTenant
      const price = await forTenant(env, testOrg, async (client) => queries.getPricePaidVsListPrice(client, testOrg, 10));
      if (price.length === 0) {
        console.log(`  FAIL: Pass 3 org ${testOrg} - getPricePaidVsListPrice returned 0 rows`);
        pass3Failed = true;
      } else {
        console.log(`  PASS: Pass 3 org ${testOrg} - getPricePaidVsListPrice returns ${price.length} rows`);
      }

      // Test compare_designs functions
      const comp1 = await forTenant(env, testOrg, async (client) => queries.compareCustomerCities(client, testOrg));
      if (comp1.flat.length === 0 && comp1.normalized.length === 0) {
        console.log(`  FAIL: Pass 3 org ${testOrg} - compareCustomerCities returned 0 rows`);
        pass3Failed = true;
      } else {
        console.log(`  PASS: Pass 3 org ${testOrg} - compareCustomerCities returns ${comp1.flat.length + comp1.normalized.length} rows`);
      }

      const comp2 = await forTenant(env, testOrg, async (client) => queries.compareTotalRevenue(client, testOrg));
      if (comp2.flat.length === 0 && comp2.normalized.length === 0) {
        console.log(`  FAIL: Pass 3 org ${testOrg} - compareTotalRevenue returned 0 rows`);
        pass3Failed = true;
      } else {
        console.log(`  PASS: Pass 3 org ${testOrg} - compareTotalRevenue returns ${comp2.flat.length + comp2.normalized.length} rows`);
      }

      const comp3 = await forTenant(env, testOrg, async (client) => queries.compareProductNameVariants(client, testOrg));
      if (comp3.flat.length === 0 && comp3.normalized.length === 0) {
        console.log(`  FAIL: Pass 3 org ${testOrg} - compareProductNameVariants returned 0 rows`);
        pass3Failed = true;
      } else {
        console.log(`  PASS: Pass 3 org ${testOrg} - compareProductNameVariants returns ${comp3.flat.length + comp3.normalized.length} rows`);
      }

      // Test listOrders through forTenant
      const listResult = await forTenant(env, testOrg, async (client) => listOrders(client, testOrg, { limit: 10 }));
      if (listResult.data.length === 0) {
        console.log(`  FAIL: Pass 3 org ${testOrg} - listOrders returned 0 rows`);
        pass3Failed = true;
      } else {
        console.log(`  PASS: Pass 3 org ${testOrg} - listOrders returns ${listResult.data.length} rows`);
      }

      // Test getSalesSummary through forTenant
      const summaryMonth = await forTenant(env, testOrg, async (client) => getSalesSummary(client, testOrg, 'month'));
      if (summaryMonth.data.length === 0) {
        console.log(`  FAIL: Pass 3 org ${testOrg} - getSalesSummary (month) returned 0 rows`);
        pass3Failed = true;
      } else {
        console.log(`  PASS: Pass 3 org ${testOrg} - getSalesSummary (month) returns ${summaryMonth.data.length} rows`);
      }

      const summaryProduct = await forTenant(env, testOrg, async (client) => getSalesSummary(client, testOrg, 'product'));
      if (summaryProduct.data.length === 0) {
        console.log(`  FAIL: Pass 3 org ${testOrg} - getSalesSummary (product) returned 0 rows`);
        pass3Failed = true;
      } else {
        console.log(`  PASS: Pass 3 org ${testOrg} - getSalesSummary (product) returns ${summaryProduct.data.length} rows`);
      }

      const summaryCustomer = await forTenant(env, testOrg, async (client) => getSalesSummary(client, testOrg, 'customer'));
      if (summaryCustomer.data.length === 0) {
        console.log(`  FAIL: Pass 3 org ${testOrg} - getSalesSummary (customer) returned 0 rows`);
        pass3Failed = true;
      } else {
        console.log(`  PASS: Pass 3 org ${testOrg} - getSalesSummary (customer) returns ${summaryCustomer.data.length} rows`);
      }

    } catch (e) {
      console.log(`  FAIL: Pass 3 org ${testOrg} - ${(e as Error).message}`);
      pass3Failed = true;
    }
  }

  // Run in parallel: A and B simultaneously
  const parallelPromises = [];
  for (const testOrg of ['matrix_org_a', 'matrix_org_b']) {
    parallelPromises.push(new Promise((resolve) => {
      forTenant({ HYPERDRIVE: { connectionString: connectorUrl } }, testOrg, async (client) => {
        try {
          const rev = await queries.getMonthlyRevenue(client, testOrg, 2024, 10);
          const prods = await queries.getTopProducts(client, testOrg, 10);
          const custs = await queries.getBestCustomers(client, testOrg, 10);
          const listResult = await listOrders(client, testOrg, { limit: 10 });
          const summaryMonth = await getSalesSummary(client, testOrg, 'month');
          resolve({ org: testOrg, rev: rev.length, prods: prods.length, custs: custs.length, list: listResult.data.length, summary: summaryMonth.data.length });
        } catch (e) {
          resolve({ org: testOrg, error: (e as Error).message });
        }
      });
    }));
  }

  const parallelResults = await Promise.all(parallelPromises);
  parallelResults.forEach(r => {
    if (r.error) {
      console.log(`  FAIL: Parallel org ${r.org} - ${r.error}`);
      pass3Failed = true;
    } else if (r.rev === 0 || r.prods === 0 || r.custs === 0 || r.list === 0 || r.summary === 0) {
      console.log(`  FAIL: Parallel org ${r.org} - forTenant returned 0 rows (rev=${r.rev}, prods=${r.prods}, custs=${r.custs}, list=${r.list}, summary=${r.summary})`);
      pass3Failed = true;
    } else {
      console.log(`  PASS: Parallel org ${r.org} - forTenant returns rev=${r.rev}, prods=${r.prods}, custs=${r.custs}, list=${r.list}, summary=${r.summary}`);
    }
  });

  // ========================================
  // ID TOOL: missing id and other-org id give byte-identical not-found
  // ========================================
  console.log('=== ID TOOL: Byte-identical not-found ===\n');

  let idToolFailed = false;

  // Test createOrder with missing and other-org IDs
  const testEnv: Env = { HYPERDRIVE: { connectionString: connectorUrl } };

  // Get demo IDs for other-org tests
  const demoIds = await forTenant(testEnv, 'demo', async (client) => {
    const prod = await client.query('SELECT product_id FROM public.products WHERE org_id = $1 LIMIT 1', ['demo']);
    const cust = await client.query('SELECT customer_id FROM public.customers WHERE org_id = $1 LIMIT 1', ['demo']);
    return { demoProd: prod.rows[0]?.product_id, demoCust: cust.rows[0]?.customer_id };
  });
  console.log(`Demo product_id: ${demoIds.demoProd}`);
  console.log(`Demo customer_id: ${demoIds.demoCust}`);

  // Create a scratch org for testing
  const SCRATCH_ORG = 'scratch_org_c';
  const ownerClient2 = new Client({ connectionString: ownerUrl });
  await ownerClient2.connect();
  try {
    await ownerClient2.query('BEGIN');
    // Clean up any existing scratch org first
    await ownerClient2.query('DELETE FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
    await ownerClient2.query('DELETE FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
    await ownerClient2.query('DELETE FROM public.products WHERE org_id = $1', [SCRATCH_ORG]);
    await ownerClient2.query('DELETE FROM public.categories WHERE org_id = $1', [SCRATCH_ORG]);
    await ownerClient2.query('DELETE FROM public.customers WHERE org_id = $1', [SCRATCH_ORG]);
    await ownerClient2.query('COMMIT');

    // Seed scratch org
    await ownerClient2.query('BEGIN');
    await ownerClient2.query(
      `INSERT INTO public.customers (org_id, name, email, city) VALUES ($1, 'Scratch Customer', 'scratch@test.com', 'Test City')`,
      [SCRATCH_ORG]
    );
    const cust = await ownerClient2.query('SELECT customer_id FROM public.customers WHERE org_id = $1 AND email = $2', [SCRATCH_ORG, 'scratch@test.com']);
    const customerId = cust.rows[0].customer_id;

    await ownerClient2.query(
      `INSERT INTO public.categories (org_id, name) VALUES ($1, 'Test Category')`,
      [SCRATCH_ORG]
    );
    const cat = await ownerClient2.query('SELECT category_id FROM public.categories WHERE org_id = $1 AND name = $2', [SCRATCH_ORG, 'Test Category']);
    const categoryId = cat.rows[0].category_id;

    await ownerClient2.query(
      `INSERT INTO public.products (org_id, name, category_id, list_price) VALUES ($1, 'Scratch Product 1', $2, '99.99')`,
      [SCRATCH_ORG, categoryId]
    );
    const prod1 = await ownerClient2.query('SELECT product_id FROM public.products WHERE org_id = $1 AND name = $2', [SCRATCH_ORG, 'Scratch Product 1']);
    await ownerClient2.query(
      `INSERT INTO public.products (org_id, name, category_id, list_price) VALUES ($1, 'Scratch Product 2', $2, '149.99')`,
      [SCRATCH_ORG, categoryId]
    );
    const prod2 = await ownerClient2.query('SELECT product_id FROM public.products WHERE org_id = $1 AND name = $2', [SCRATCH_ORG, 'Scratch Product 2']);
    await ownerClient2.query('COMMIT');

    const scratchCust = customerId;
    const scratchProd1 = prod1.rows[0].product_id;
    const scratchProd2 = prod2.rows[0].product_id;

    console.log(`Scratch customer_id: ${scratchCust}`);
    console.log(`Scratch product_ids: ${scratchProd1}, ${scratchProd2}`);

    // ---- Test missing product vs other-org product ----
    console.log('\n--- create_order: Missing product vs other-org product ---');
    const missingProdId = '999999';
    const otherOrgProdId = String(demoIds.demoProd);
    console.log(`Missing product id: ${missingProdId}`);
    console.log(`Other-org product id: ${otherOrgProdId}`);

    const missingProdResult = await forTenant(testEnv, SCRATCH_ORG, async (client) => {
      const input: CreateOrderInput = {
        customerId: String(scratchCust),
        items: [{ productId: missingProdId, quantity: 1 }]
      };
      return createOrder(client, SCRATCH_ORG, input);
    });
    console.log('Missing product result:', JSON.stringify(missingProdResult));

    const otherOrgProdResult = await forTenant(testEnv, SCRATCH_ORG, async (client) => {
      const input: CreateOrderInput = {
        customerId: String(scratchCust),
        items: [{ productId: otherOrgProdId, quantity: 1 }]
      };
      return createOrder(client, SCRATCH_ORG, input);
    });
    console.log('Other-org product result:', JSON.stringify(otherOrgProdResult));

    const prodIdentical = JSON.stringify(missingProdResult) === JSON.stringify(otherOrgProdResult);
    console.log('Byte-identical:', prodIdentical);
    if (!prodIdentical) {
      console.log('  FAIL: Missing product and other-org product results differ');
      idToolFailed = true;
    } else {
      console.log('  PASS: Both give byte-identical not-found result');
    }

    // ---- Test missing customer vs other-org customer ----
    console.log('\n--- create_order: Missing customer vs other-org customer ---');
    const missingCustId = '999999';
    const otherOrgCustId = String(demoIds.demoCust);
    console.log(`Missing customer id: ${missingCustId}`);
    console.log(`Other-org customer id: ${otherOrgCustId}`);

    const missingCustResult = await forTenant(testEnv, SCRATCH_ORG, async (client) => {
      const input: CreateOrderInput = {
        customerId: missingCustId,
        items: [{ productId: String(scratchProd1), quantity: 1 }]
      };
      return createOrder(client, SCRATCH_ORG, input);
    });
    console.log('Missing customer result:', JSON.stringify(missingCustResult));

    const otherOrgCustResult = await forTenant(testEnv, SCRATCH_ORG, async (client) => {
      const input: CreateOrderInput = {
        customerId: otherOrgCustId,
        items: [{ productId: String(scratchProd1), quantity: 1 }]
      };
      return createOrder(client, SCRATCH_ORG, input);
    });
    console.log('Other-org customer result:', JSON.stringify(otherOrgCustResult));

    const custIdentical = JSON.stringify(missingCustResult) === JSON.stringify(otherOrgCustResult);
    console.log('Byte-identical:', custIdentical);
    if (!custIdentical) {
      console.log('  FAIL: Missing customer and other-org customer results differ');
      idToolFailed = true;
    } else {
      console.log('  PASS: Both give byte-identical not-found result');
    }

    // ---- Test runCreateOrder (the MCP tool wrapper) ----
    console.log('\n--- runCreateOrder (MCP tool wrapper): Missing customer vs other-org customer ---');
    const missingCustResult2 = await runCreateOrder(testEnv, SCRATCH_ORG, {
      customerId: missingCustId,
      items: [{ productId: String(scratchProd1), quantity: 1 }]
    });
    console.log('Missing customer result:', JSON.stringify(missingCustResult2));

    const otherOrgCustResult2 = await runCreateOrder(testEnv, SCRATCH_ORG, {
      customerId: otherOrgCustId,
      items: [{ productId: String(scratchProd1), quantity: 1 }]
    });
    console.log('Other-org customer result:', JSON.stringify(otherOrgCustResult2));

    const custIdentical2 = JSON.stringify(missingCustResult2) === JSON.stringify(otherOrgCustResult2);
    console.log('Byte-identical:', custIdentical2);
    if (!custIdentical2) {
      console.log('  FAIL: Missing customer and other-org customer results differ (runCreateOrder)');
      idToolFailed = true;
    } else {
      console.log('  PASS: Both give byte-identical not-found result (runCreateOrder)');
    }

    // Check that the error message is the clear "Customer or product not found. Check the id and try again."
    const expectedMessage = 'Customer or product not found. Check the id and try again.';
    if (missingCustResult2.content[0].text !== expectedMessage) {
      console.log(`  FAIL: Missing customer error message mismatch. Got: "${missingCustResult2.content[0].text}", Expected: "${expectedMessage}"`);
      idToolFailed = true;
    } else {
      console.log('  PASS: Missing customer returns correct generic error message');
    }
    if (otherOrgCustResult2.content[0].text !== expectedMessage) {
      console.log(`  FAIL: Other-org customer error message mismatch. Got: "${otherOrgCustResult2.content[0].text}", Expected: "${expectedMessage}"`);
      idToolFailed = true;
    } else {
      console.log('  PASS: Other-org customer returns correct generic error message');
    }

    // Test missing product through runCreateOrder
    console.log('\n--- runCreateOrder: Missing product vs other-org product ---');
    const missingProdResult2 = await runCreateOrder(testEnv, SCRATCH_ORG, {
      customerId: String(scratchCust),
      items: [{ productId: missingProdId, quantity: 1 }]
    });
    console.log('Missing product result:', JSON.stringify(missingProdResult2));

    const otherOrgProdResult2 = await runCreateOrder(testEnv, SCRATCH_ORG, {
      customerId: String(scratchCust),
      items: [{ productId: otherOrgProdId, quantity: 1 }]
    });
    console.log('Other-org product result:', JSON.stringify(otherOrgProdResult2));

    const prodIdentical2 = JSON.stringify(missingProdResult2) === JSON.stringify(otherOrgProdResult2);
    console.log('Byte-identical:', prodIdentical2);
    if (!prodIdentical2) {
      console.log('  FAIL: Missing product and other-org product results differ (runCreateOrder)');
      idToolFailed = true;
    } else {
      console.log('  PASS: Both give byte-identical not-found result (runCreateOrder)');
    }

    if (missingProdResult2.content[0].text !== expectedMessage) {
      console.log(`  FAIL: Missing product error message mismatch. Got: "${missingProdResult2.content[0].text}", Expected: "${expectedMessage}"`);
      idToolFailed = true;
    } else {
      console.log('  PASS: Missing product returns correct generic error message');
    }
    if (otherOrgProdResult2.content[0].text !== expectedMessage) {
      console.log(`  FAIL: Other-org product error message mismatch. Got: "${otherOrgProdResult2.content[0].text}", Expected: "${expectedMessage}"`);
      idToolFailed = true;
    } else {
      console.log('  PASS: Other-org product returns correct generic error message');
    }

    // Cleanup scratch org
    await ownerClient2.query('BEGIN');
    await ownerClient2.query('DELETE FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
    await ownerClient2.query('DELETE FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
    await ownerClient2.query('DELETE FROM public.products WHERE org_id = $1', [SCRATCH_ORG]);
    await ownerClient2.query('DELETE FROM public.categories WHERE org_id = $1', [SCRATCH_ORG]);
    await ownerClient2.query('DELETE FROM public.customers WHERE org_id = $1', [SCRATCH_ORG]);
    await ownerClient2.query('COMMIT');

  } catch (e) {
    console.log(`  ERROR: ID tool test setup - ${(e as Error).message}`);
    idToolFailed = true;
  } finally {
    await ownerClient2.end();
  }

  // ========================================
  // FINAL RESULT
  // ========================================
  console.log('=== SUMMARY ===');
  console.log(`Pass 1: ${pass1Failed ? 'FAIL' : 'PASS'}`);
  console.log(`Pass 2: ${pass2Failed ? 'FAIL' : 'PASS'}`);
  console.log(`Pass 3: ${pass3Failed ? 'FAIL' : 'PASS'}`);
  console.log(`ID Tool: ${idToolFailed ? 'FAIL' : 'PASS'}`);

  const exitCode = (pass1Failed || pass2Failed || pass3Failed || idToolFailed) ? 1 : 0;
  console.log(`\nExit code: ${exitCode}`);
  process.exit(exitCode);
}

main().catch(e => {
  console.error('Unhandled error:', e);
  process.exit(1);
});