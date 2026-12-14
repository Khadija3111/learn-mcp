import { Client } from "pg";
import * as fs from "fs";

const devVars = fs.readFileSync(".dev.vars", "utf8");

// Use MIGRATE_DATABASE_URL for neondb_owner direct connection
const migrateUrlMatch = devVars.match(/^MIGRATE_DATABASE_URL.*?['\"]([^'\"]+)['\"]/m);
if (!migrateUrlMatch) {
  console.log("ERROR: Could not find MIGRATE_DATABASE_URL");
  process.exit(1);
}
const fullUrl = migrateUrlMatch[1];

const tables = [
  { schema: "public", name: "categories" },
  { schema: "public", name: "customers" },
  { schema: "public", name: "products" },
  { schema: "public", name: "orders" },
  { schema: "public", name: "order_items" },
  { schema: "staging", name: "flat_sales" },
  { schema: "staging", name: "orders_1nf" },
  { schema: "staging", name: "orders_2nf" },
  { schema: "staging", name: "order_items_1nf" },
  { schema: "staging", name: "order_items_2nf" },
  { schema: "staging", name: "products_2nf" }
];

async function main() {
  // 1. Check pg_policies on public.orders
  console.log("=== 1. PG_POLICIES on public.orders ===");
  const client1 = new Client({ connectionString: fullUrl });
  await client1.connect();
  const result1 = await client1.query("SELECT polname, polcmd, polqual, polwithcheck FROM pg_policy WHERE polrelid = 'orders'::regclass");
  console.log(JSON.stringify(result1.rows, null, 2));
  await client1.end();

  // 2. Check planted directory
  console.log("\n=== 2. PLANTED DIRECTORY ===");
  const plantedPath = "scripts/planted";
  if (fs.existsSync(plantedPath)) {
    const entries = fs.readdirSync(plantedPath);
    console.log("Planted directory exists with files:");
    if (entries.length === 0) {
      console.log("(empty directory)");
    } else {
      console.log(JSON.stringify(entries));
    }
  } else {
    fs.mkdirSync(plantedPath, { recursive: true });
    console.log("Created empty planted directory");
  }

  // 3. Row counts by org for all 11 tables
  console.log("\n=== 3. ROW COUNTS BY ORG ===");
  const client3 = new Client({ connectionString: fullUrl });
  await client3.connect();
  for (const table of tables) {
    const r = await client3.query(`SELECT COUNT(*) as cnt FROM ${table.schema}.${table.name} WHERE org_id = 'matrix_org_a'`);
    const r2 = await client3.query(`SELECT COUNT(*) as cnt FROM ${table.schema}.${table.name} WHERE org_id = 'matrix_org_b'`);
    const r3 = await client3.query(`SELECT COUNT(*) as cnt FROM ${table.schema}.${table.name} WHERE org_id = 'demo'`);
    console.log(`${table.schema}.${table.name}: A=${r.rows[0].cnt}, B=${r2.rows[0].cnt}, demo=${r3.rows[0].cnt}`);
  }
  await client3.end();
}

main().catch(e => {
  console.error("ERROR:", e.message);
  process.exit(1);
});