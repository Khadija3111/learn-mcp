import { Client } from 'pg';

async function checkBranch(branchName, connectionString) {
  console.log(`\n=== ${branchName} ===`);
  const client = new Client({ connectionString });
  await client.connect();
  
  try {
    // List databases
    const dbRes = await client.query('SELECT datname FROM pg_database');
    console.log('Databases:', dbRes.rows.map(r => r.datname));
    
    // List tables in neondb
    if (dbRes.rows.some(r => r.datname === 'neondb')) {
      await client.query('SET search_path TO neondb');
      const tablesRes = await client.query(`
        SELECT t.table_name 
        FROM information_schema.tables t 
        WHERE t.table_schema = 'public' 
        AND t.table_type = 'BASE TABLE'
        ORDER BY t.table_name
      `);
      console.log('Tables:', tablesRes.rows.map(r => r.table_name));
      
      // Check for orders table details
      const ordersRes = await client.query(`
        SELECT org_id, COUNT(*) as cnt 
        FROM public.orders 
        GROUP BY org_id 
        ORDER BY org_id
      `);
      console.log('Orders by org_id:', ordersRes.rows);
    }
    
    // List roles
    const rolesRes = await client.query('SELECT rolname FROM pg_roles');
    console.log('Roles containing step06:', rolesRes.rows.filter(r => r.rolname.includes('step06')).map(r => r.rolname));
    
    // Check RLS on tables
    const tables = await client.query(`
      SELECT t.table_name, relrowsecurity, relforcerowsecurity
      FROM pg_class c
      JOIN information_schema.tables t ON c.relname = t.table_name
      WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE'
    `);
    console.log('RLS status:', tables.rows.filter(r => r.relrowsecurity || r.relforcerowsecurity).map(r => ({
      table: r.table_name,
      rowsecurity: r.relrowsecurity,
      forcerowsecurity: r.relforcerowsecurity
    }));
  } catch (err) {
    console.error('Error:', err.message);
  } finally {
    await client.end();
  }
}

// Branch 1: step 8 (original branch)
const step8Conn = 'postgresql://neondb_owner:npg_jS2o7ReiDFZO@ep-purple-thunder-be0r6x9v-pooler.c-9.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require';

// Branch 2: new step 9 (active)
const step9Conn = 'postgresql://neondb_owner:npg_jS2o7ReiDFZO@ep-weathered-fire-benve9zz-pooler.c-9.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require';

// Branch 3: step-07 old (original)
const step07OldConn = 'postgresql://neondb_owner:npg_jS2o7ReiDFZO@ep-aged-rain-beyjt14m.c-9.us-east-2.aws.neon.tech/stockroom_enterprise?sslmode=require&channel_binding=require';

checkBranch('step 8', step8Conn);
checkBranch('new step 9', step9Conn);
checkBranch('step-07 old', step07OldConn);
" 2>&1