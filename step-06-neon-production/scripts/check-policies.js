const { Client } = require('pg');
const fs = require('fs');
const devVars = fs.readFileSync('.dev.vars', 'utf8');
const lines = devVars.trim().split('\n');
const passwordLine = lines.find(l => /^PASSWORD=/.test(l));
const password = passwordLine ? passwordLine.split('=')[1].trim().replace(/^['"]|['"]$/g, '') : '';
const hostMatch = devVars.match(/postgresql:\/\/[^:]+:[^@]+@([^\/]+)/);
const hostname = hostMatch ? hostMatch[1] : '';

const ownerClient = new Client({ connectionString: `postgresql://neondb_owner:${password}@${hostname}/neondb?sslmode=require` });
const connectorClient = new Client({ connectionString: `postgresql://step06_connector:${password}@${hostname}/neondb?sslmode=require&channel_binding=require` });

async function main() {
  await ownerClient.connect();
  await connectorClient.connect();

  // Check pg_policies on public.orders
  const policies = await ownerClient.query("SELECT polname, polcmd, polqual, polwithcheck FROM pg_policy WHERE polrelid = 'orders'::regclass");
  console.log("=== pg_policies on public.orders ===");
  policies.rows.forEach(p => console.log(`polname: ${p.polname}, polcmd: ${p.polcmd}, polqual: ${p.polqual}, polwithcheck: ${p.polwithcheck}`));

  // Check current_user and BYPASSRLS for connector
  const userCheck = await connectorClient.query("SELECT current_user AS u, (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypassrls");
  console.log(`\nCurrent user: ${userCheck.rows[0].u}, BYPASSRLS: ${userCheck.rows[0].bypassrls}`);

  await ownerClient.end();
  await connectorClient.end();
}

main();