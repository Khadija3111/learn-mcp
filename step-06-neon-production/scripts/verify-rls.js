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

const conn = new Client({ connectionString: connectorUrl });

async function main() {
  await conn.connect();

  // 1. With no set_config: count(*) = 0 on all tables
  console.log('=== NO set_config (should all be 0) ===');
  const tables = ['public.categories','public.customers','public.products','public.orders','public.order_items',
    'staging.flat_sales','staging.orders_1nf','staging.order_items_1nf','staging.orders_2nf','staging.order_items_2nf','staging.products_2nf'];
  for (const t of tables) {
    try {
      const r = await conn.query(`SELECT COUNT(*) FROM ${t}`);
      console.log(`${t}: ${r.rows[0].count}`);
    } catch (e) {
      console.log(`${t}: ERROR - ${e.message}`);
    }
  }

  // 2. With set_config('app.tenant_id','demo',true): counts match demo
  console.log('\n=== WITH set_config demo ===');
  await conn.query("SELECT set_config('app.tenant_id', 'demo', true)");
  for (const t of tables) {
    try {
      const r = await conn.query(`SELECT COUNT(*) FROM ${t}`);
      console.log(`${t}: ${r.rows[0].count}`);
    } catch (e) {
      console.log(`${t}: ERROR - ${e.message}`);
    }
  }

  // 3. Wrong-org INSERT refused
  console.log('\n=== WRONG-ORG INSERT TEST ===');
  await conn.query("SELECT set_config('app.tenant_id', 'demo', true)");
  try {
    await conn.query("INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ('other', 'TEST-1', '2024-01-01', 1)");
    console.log('INSERT: ALLOWED (should be refused)');
  } catch (e) {
    console.log('INSERT: REFUSED -', e.message.split('\n')[0]);
  }

  // 4. relrowsecurity and relforcerowsecurity
  console.log('\n=== RLS FLAGS ===');
  const rls = await conn.query(`
    SELECT relname, relrowsecurity, relforcerowsecurity
    FROM pg_class
    WHERE relname IN ('categories','customers','products','orders','order_items','flat_sales','orders_1nf','order_items_1nf','orders_2nf','order_items_2nf','products_2nf')
    AND relnamespace IN (SELECT oid FROM pg_namespace WHERE nspname IN ('public','staging'))
    ORDER BY relnamespace, relname
  `);
  console.table(rls.rows);

  // 5. No CREATE privilege on schemas
  console.log('\n=== SCHEMA PRIVILEGES ===');
  const hasCreatePublic = await conn.query("SELECT has_schema_privilege('step06_connector', 'public', 'CREATE')");
  const hasCreateStaging = await conn.query("SELECT has_schema_privilege('step06_connector', 'staging', 'CREATE')");
  console.log('CREATE on public:', hasCreatePublic.rows[0].has_schema_privilege);
  console.log('CREATE on staging:', hasCreateStaging.rows[0].has_schema_privilege);

  // 6. No SELECT on schema_migrations
  console.log('\n=== SCHEMA_MIGRATIONS ACCESS ===');
  try {
    const r = await conn.query('SELECT COUNT(*) FROM public.schema_migrations');
    console.log('schema_migrations: ALLOWED -', r.rows[0].count);
  } catch (e) {
    console.log('schema_migrations: REFUSED -', e.message.split('\n')[0]);
  }

  // 7. No UPDATE or DELETE on orders
  console.log('\n=== ORDERS UPDATE/DELETE ===');
  const upd = await conn.query("SELECT has_table_privilege('step06_connector', 'public.orders', 'UPDATE')");
  const del = await conn.query("SELECT has_table_privilege('step06_connector', 'public.orders', 'DELETE')");
  console.log('UPDATE on orders:', upd.rows[0].has_table_privilege);
  console.log('DELETE on orders:', del.rows[0].has_table_privilege);

  // 8. has_table_privilege TRUNCATE false for both roles
  console.log('\n=== TRUNCATE PRIVILEGES ===');
  for (const t of ['categories','customers','products','orders','order_items','flat_sales']) {
    const schema = t === 'flat_sales' ? 'staging' : 'public';
    const c1 = await conn.query(`SELECT has_table_privilege('step06_connector', '${schema}.${t}', 'TRUNCATE')`);
    const c2 = await conn.query(`SELECT has_table_privilege('neondb_owner', '${schema}.${t}', 'TRUNCATE')`);
    console.log(`${schema}.${t}: connector=${c1.rows[0].has_table_privilege}, owner=${c2.rows[0].has_table_privilege}`);
  }

  // 9. pg_proc no SECURITY DEFINER functions
  console.log('\n=== SECURITY DEFINER FUNCTIONS ===');
  const secDef = await conn.query("SELECT proname FROM pg_proc WHERE proconfig IS NOT NULL");
  console.log(secDef.rows.length === 0 ? 'NONE' : secDef.rows);

  // 10. pg_class no views or materialized views
  console.log('\n=== VIEWS/MATVIEWS ===');
  const views = await conn.query("SELECT relname FROM pg_class WHERE relkind IN ('v','m')");
  console.log(views.rows.length === 0 ? 'NONE' : views.rows);

  await conn.end();
}

main().catch(e => console.error(e.message));