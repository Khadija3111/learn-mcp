// Debug: test if pg error 22012 thrown inside forTenant causes rollback
const { Client } = require('pg');
const fs = require('fs');

// Load .dev.vars
const devVars = fs.readFileSync('.dev.vars', 'utf8');
const lines = devVars.trim().split('\n').filter(l => l.includes('=') && !l.startsWith('#'));
const vars = {};
for (const line of lines) {
  const [key, ...rest] = line.split('=');
  const val = rest.join('=').trim();
  vars[key.trim()] = val.replace(/^['"]|['"]$/g, '');
}

const ownerUrl = vars['MIGRATE_DATABASE_URL'];
if (!ownerUrl) {
  console.error('MIGRATE_DATABASE_URL not found in .dev.vars');
  process.exit(1);
}

// Patch prototype BEFORE creating any clients
const originalQuery = Client.prototype.query;
Client.prototype.query = async function(sql, params) {
  if (/insert\s+into\s+order_items/i.test(sql)) {
    console.log('PROTOTYPE PATCH: injecting error on order_items INSERT');
    try {
      await originalQuery.call(this, 'SELECT 1/0', []);
    } catch (e) {
      const err = new Error('division by zero');
      err.code = '22012';
      console.log('THROWING pg error 22012');
      throw err;
    }
  }
  return originalQuery.call(this, sql, params);
};

async function main() {
  // Simulate forTenant behavior
  const client = new Client({ connectionString: ownerUrl });
  await client.connect();
  
  try {
    await client.query('BEGIN');
    console.log('BEGIN executed');
    
    // This is what createOrder does - insert order_items
    try {
      await client.query('INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)', ['test-org', 'ORD-00001', 'prod-1', 1]);
      console.log('INSERT succeeded (unexpected)');
    } catch (e) {
      console.log('INSERT caught error:', e.code, e.message);
      // Rethrow so forTenant can catch
      throw e;
    }
    
    try {
      await client.query('COMMIT');
      console.log('COMMIT executed (unexpected if error was thrown)');
    } catch (e) {
      console.log('COMMIT caught error:', e.code);
      try { await client.query('ROLLBACK'); } catch {}
    }
  } catch (e) {
    console.log('Top-level catch error:', e.code);
    try { await client.query('ROLLBACK'); } catch {}
  } finally {
    await client.end();
  }
}

main();
