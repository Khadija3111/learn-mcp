import { Client } from "pg";
import * as fs from "fs";

const devVars = fs.readFileSync(".dev.vars", "utf8");
const lines = devVars.trim().split("\n").filter(l => l.includes("=") && !l.startsWith("#"));
const vars: Record<string, string> = {};
for (const line of lines) {
  const [key, ...rest] = line.split("=");
  vars[key.trim()] = rest.join("=").trim().replace(/^["']|["']$/g, "");
}

const url = vars["MIGRATE_DATABASE_URL"];
const client = new Client({
  connectionString: url,
  statement_timeout: 10000,
  query_timeout: 10000,
  connectionTimeoutMillis: 5000
});

client.connect()
  .then(async () => {
    const r = await client.query("SELECT polname, polcmd, polqual, polwithcheck FROM pg_policy WHERE polrelid = 'orders'::regclass");
    console.log(JSON.stringify(r.rows, null, 2));
    await client.end();
  })
  .catch(e => {
    console.error("ERROR:", e.message);
    process.exit(1);
  });
