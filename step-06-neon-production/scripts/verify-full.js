const { Client } = require('pg');

async function verify(branchName, connectorUrl) {
  console.log(`\n========== ${branchName} ==========`);
  console.log('Host:', new URL(connectorUrl).hostname);

  const conn = new Client({ connectionString: connectorUrl });
  await conn.connect();

  const tables = [
    'public.categories','public.customers','public.products','public.orders','public.order_items',
    'staging.flat_sales','staging.orders_1nf','staging.order_items_1nf',
    'staging.orders_2nf','staging.order_items_2nf','staging.products_2nf'
  ];

  // 1. Inside transaction with set_config
  console.log('\n--- 1. BEGIN + set_config(demo) counts ---');
  await conn.query('BEGIN');
  await conn.query("SELECT set_config('app.tenant_id', 'demo', true)");
  const setting = await conn.query("SELECT current_setting('app.tenant_id', true)");
  console.log('current_setting:', setting.rows[0].current_setting);

  for (const t of tables) {
    const r = await conn.query(`SELECT COUNT(*) FROM ${t}`);
    console.log(`${t}: ${r.rows[0].count}`);
  }
  await conn.query('COMMIT');

  // 2. After COMMIT, setting should be empty
  console.log('\n--- 2. After COMMIT, current_setting ---');
  const after = await conn.query("SELECT current_setting('app.tenant_id', true)");
  console.log('current_setting:', JSON.stringify(after.rows[0].current_setting));

  // 3. Remaining checks
  console.log('\n--- 3. No SELECT on schema_migrations ---');
  try {
    await conn.query('SELECT COUNT(*) FROM public.schema_migrations');
    console.log('schema_migrations: ALLOWED (BAD)');
  } catch (e) {
    console.log('schema_migrations: REFUSED -', e.message.split('\n')[0]);
  }

  console.log('\n--- 4. No UPDATE/DELETE on orders ---');
  const upd = await conn.query("SELECT has_table_privilege('step06_connector', 'public.orders', 'UPDATE')");
  const del = await conn.query("SELECT has_table_privilege('step06_connector', 'public.orders', 'DELETE')");
  console.log('UPDATE on orders:', upd.rows[0].has_table_privilege);
  console.log('DELETE on orders:', del.rows[0].has_table_privilege);

  console.log('\n--- 5. TRUNCATE false for both roles ---');
  for (const t of ['categories','customers','products','orders','order_items','flat_sales']) {
    const schema = t === 'flat_sales' ? 'staging' : 'public';
    const c1 = await conn.query(`SELECT has_table_privilege('step06_connector', '${schema}.${t}', 'TRUNCATE')`);
    const c2 = await conn.query(`SELECT has_table_privilege('neondb_owner', '${schema}.${t}', 'TRUNCATE')`);
    console.log(`${schema}.${t}: connector=${c1.rows[0].has_table_privilege}, owner=${c2.rows[0].has_table_privilege}`);
  }

  console.log('\n--- 6. No SECURITY DEFINER functions ---');
  const secDef = await conn.query("SELECT proname FROM pg_proc WHERE proconfig IS NOT NULL");
  console.log(secDef.rows.length === 0 ? 'NONE' : secDef.rows);

  console.log('\n--- 7. No user views/materialized views ---');
  const views = await conn.query("SELECT relname, relnamespace::regnamespace FROM pg_class WHERE relkind IN ('v','m') AND relnamespace NOT IN (SELECT oid FROM pg_namespace WHERE nspname LIKE 'pg_%' OR nspname = 'information_schema')");
  console.log(views.rows.length === 0 ? 'NONE' : views.rows);

  await conn.end();
}

async function main() {
  // Read URLs from .dev.vars
  const fs = require('fs');
  const devVars = fs.readFileSync('.dev.vars', 'utf8');
  const lines = devVars.trim().split('\n').filter(l => l.includes('=') && !l.startsWith('#'));
  const vars = {};
  for (const line of lines) {
    const [key, ...rest] = line.split('=');
    const val = rest.join('=').trim();
    // Handle 'KEY = value' and 'KEY=value' formats, strip quotes
    vars[key.trim()] = val.replace(/^['"]|['"]$/g, '');
  }

  const password = vars['PASSWORD'];
  const devConnector = `postgresql://step06_connector:${password}@ep-billowing-breeze-bedjgiz3.c-9.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require`;
  const prodConnector = `postgresql://step06_connector:${password}@ep-misty-pine-becchjxz.c-9.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require`;

  await verify('DEV', devConnector);
  await verify('STEP-06', prodConnector);
}

main().catch(e => console.error(e.message));