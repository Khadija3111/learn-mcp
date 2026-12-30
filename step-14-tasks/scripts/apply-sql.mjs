import { Client } from "pg";
import fs from "node:fs";

const file = process.argv[2];
if (!file) {
  console.error("Usage: node scripts/apply-sql.mjs <path-to-sql>");
  process.exit(1);
}

const text = fs.readFileSync(".dev.vars", "utf8");
const ownerUrl = text.match(/^MIGRATE_DATABASE_URL=(.+)$/m)?.[1]?.trim();
if (!ownerUrl) throw new Error("MIGRATE_DATABASE_URL is missing from .dev.vars");

const client = new Client({ connectionString: ownerUrl });
await client.connect();
try {
  const who = await client.query("SELECT current_user, current_database()");
  console.log(`Applying ${file} as ${who.rows[0].current_user} on ${who.rows[0].current_database}`);
  await client.query(fs.readFileSync(file, "utf8"));
  console.log("Applied.");
} finally {
  await client.end();
}
