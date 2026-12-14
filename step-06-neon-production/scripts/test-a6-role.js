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
const dbUrl = vars['DATABASE_URL'];
if (!dbUrl) {
  console.error('DATABASE_URL not found in .dev.vars');
  process.exit(1);
}
const dbUrlParsed = new URL(dbUrl);
const hostname = dbUrlParsed.hostname;
const connectorUrl = `postgresql://step06_connector:${password}@${hostname}/neondb?sslmode=require&channel_binding=require`;

const ownerUrl = vars['MIGRATE_DATABASE_URL'];
if (!ownerUrl) {
  console.error('MIGRATE_DATABASE_URL not found in .dev.vars');
  process.exit(1);
}

const SCRATCH_ORG = 'scratch_org_c';

// Helper to run with tenant
async function withTenant(orgId, fn) {
  const client = new Client({ connectionString: connectorUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch {}
    throw err;
  } finally {
    await client.end();
  }
}

// Seed scratch org
async function seed() {
  const client = new Client({ connectionString: ownerUrl });
  await client.connect();
  await client.query('BEGIN');
  await client.query('DELETE FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
  await client.query('DELETE FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
  await client.query('DELETE FROM public.products WHERE org_id = $1', [SCRATCH_ORG]);
  await client.query('DELETE FROM public.categories WHERE org_id = $1', [SCRATCH_ORG]);
  await client.query('DELETE FROM public.customers WHERE org_id = $1', [SCRATCH_ORG]);

  await client.query(`INSERT INTO public.customers (org_id, name, email, city) VALUES ($1, 'Scratch Customer', 'scratch@test.com', 'Test City') RETURNING customer_id`, [SCRATCH_ORG]);
  const cust = await client.query('SELECT customer_id FROM public.customers WHERE org_id = $1 AND email = $2', [SCRATCH_ORG, 'scratch@test.com']);
  const customerId = cust.rows[0].customer_id;

  await client.query(`INSERT INTO public.categories (org_id, name) VALUES ($1, 'Test Category') RETURNING category_id`, [SCRATCH_ORG]);
  const cat = await client.query('SELECT category_id FROM public.categories WHERE org_id = $1 AND name = $2', [SCRATCH_ORG, 'Test Category']);
  const categoryId = cat.rows[0].category_id;

  await client.query(`INSERT INTO public.products (org_id, name, category_id, list_price) VALUES ($1, 'Scratch Product 1', $2, '99.99') RETURNING product_id`, [SCRATCH_ORG, categoryId]);
  await client.query(`INSERT INTO public.products (org_id, name, category_id, list_price) VALUES ($1, 'Scratch Product 2', $2, '149.99') RETURNING product_id`, [SCRATCH_ORG, categoryId]);

  const prod1 = await client.query('SELECT product_id FROM public.products WHERE org_id = $1 AND name = $2', [SCRATCH_ORG, 'Scratch Product 1']);
  const prod2 = await client.query('SELECT product_id FROM public.products WHERE org_id = $1 AND name = $2', [SCRATCH_ORG, 'Scratch Product 2']);

  await client.query('COMMIT');
  await client.end();
  console.log('  Seeding role: neondb_owner');
  return { customerId, prod1: prod1.rows[0].product_id, prod2: prod2.rows[0].product_id };
}

// Cleanup
async function cleanup() {
  const client = new Client({ connectionString: ownerUrl });
  await client.connect();
  await client.query('BEGIN');
  await client.query('DELETE FROM public.order_items WHERE org_id = $1', [SCRATCH_ORG]);
  await client.query('DELETE FROM public.orders WHERE org_id = $1', [SCRATCH_ORG]);
  await client.query('DELETE FROM public.products WHERE org_id = $1', [SCRATCH_ORG]);
  await client.query('DELETE FROM public.categories WHERE org_id = $1', [SCRATCH_ORG]);
  await client.query('DELETE FROM public.customers WHERE org_id = $1', [SCRATCH_ORG]);
  await client.query('COMMIT');
  await client.end();
  console.log('  Cleanup role: neondb_owner');
}

async function testA6() {
  console.log('=== A6: Check role inside forTenant ===');

  const scratch = await seed();

  // Check role inside handler (forTenant)
  console.log('\n--- Role check inside forTenant (handler) ---');
  const roleResult = await withTenant(SCRATCH_ORG, async (c) => {
    const r = await c.query('SELECT current_user, rolbypassrls FROM pg_roles WHERE rolname = current_user');
    return r.rows[0];
  });
  console.log('Handler role:', JSON.stringify(roleResult));

  // Also check demo org
  console.log('\n--- Role check for demo org ---');
  const demoRoleResult = await withTenant('demo', async (c) => {
    const r = await c.query('SELECT current_user, rolbypassrls FROM pg_roles WHERE rolname = current_user');
    return r.rows[0];
  });
  console.log('Demo handler role:', JSON.stringify(demoRoleResult));

  await cleanup();
}

testA6().catch(e => { console.error(e); process.exit(1); });