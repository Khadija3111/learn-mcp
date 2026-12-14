import { Client } from "pg";
import * as fs from "fs";

const devVars = fs.readFileSync(".dev.vars", "utf8");
const migrateLine = devVars.trim().split("\n").find(l => /^MIGRATE_DATABASE_URL\s*=/.test(l));
const migrateUrlMatch = migrateLine ? migrateLine.match(/['"]([^'"]+)['"]/) : null;
const migrateUrl = migrateUrlMatch ? migrateUrlMatch[1] : "";

const client = new Client({ connectionString: migrateUrl });
client.connect().then(async () => {
  const r = await client.query(`
    SELECT column_name, data_type
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders'
    ORDER BY ordinal_position
  `);
  console.log("orders columns:", JSON.stringify(r.rows, null, 2));
  const r2 = await client.query(`
    SELECT column_name, data_type
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'order_items'
    ORDER BY ordinal_position
  `);
  console.log("order_items columns:", JSON.stringify(r2.rows, null, 2));
  await client.end();
});