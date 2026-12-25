import { Client } from "pg";
import fs from "node:fs";

function readDevVars() {
  const text = fs.readFileSync(".dev.vars", "utf8");
  const vars = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (match) vars[match[1]] = match[2].trim();
  }
  return vars;
}

const COMPANY_A = "rls-test-company-a";
const COMPANY_B = "rls-test-company-b";
const COMPANY_C = "rls-test-company-c";

const vars = readDevVars();
const ownerUrl = vars.MIGRATE_DATABASE_URL;
const connectorUrl = vars.TEST_DATABASE_URL_CONNECTOR;
if (!ownerUrl) throw new Error("MIGRATE_DATABASE_URL is missing from .dev.vars");
if (!connectorUrl) throw new Error("TEST_DATABASE_URL_CONNECTOR is missing from .dev.vars");

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail !== undefined ? `: ${detail}` : ""}`);
}

// --- Owner setup: seed two synthetic rows (one per tenant) using tenant context ---
const owner = new Client({ connectionString: ownerUrl });
await owner.connect();
try {
  const who = await owner.query("SELECT current_user, current_database()");
  console.log(`Owner setup connected as ${who.rows[0].current_user} on ${who.rows[0].current_database}`);

  await owner.query("BEGIN");
  for (const [companyId, label] of [[COMPANY_A, "A"], [COMPANY_B, "B"]]) {
    await owner.query("SELECT set_config('app.tenant_id', $1, true)", [companyId]);
    await owner.query("DELETE FROM public.company_playbook WHERE company_id = $1", [companyId]);
    await owner.query(
      `INSERT INTO public.company_playbook (company_id, sales_targets, product_terms, signoff_steps, version, updated_at)
       VALUES ($1, $2, $3, $4, 1, now())`,
      [companyId, `${label} targets`, `${label} terms`, `${label} steps`]
    );
  }
  await owner.query("COMMIT");
  console.log(`Owner setup seeded synthetic rows: ${COMPANY_A}, ${COMPANY_B}`);
} finally {
  await owner.end();
}

// --- Connector verification ---
const connector = new Client({ connectionString: connectorUrl });
await connector.connect();
try {
  const who = await connector.query("SELECT current_user, current_database()");
  console.log(`Connector connected as ${who.rows[0].current_user} on ${who.rows[0].current_database}`);
  const role = await connector.query("SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user");
  console.log(`Connector rolbypassrls: ${role.rows[0]?.rolbypassrls}`);

  const rls = await connector.query(`
    SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'company_playbook'
  `);
  console.log("RLS flags:", JSON.stringify(rls.rows));
  check(
    "RLS enabled and forced on company_playbook",
    rls.rows.length === 1 && rls.rows[0].relrowsecurity === true && rls.rows[0].relforcerowsecurity === true,
    JSON.stringify(rls.rows[0] ?? null)
  );

  const grants = await connector.query(`
    SELECT privilege_type
    FROM information_schema.role_table_grants
    WHERE table_schema = 'public' AND table_name = 'company_playbook' AND grantee = 'step06_connector'
    ORDER BY privilege_type
  `);
  const privileges = grants.rows.map((r) => r.privilege_type);
  console.log("Connector grants:", JSON.stringify(privileges));
  check(
    "step06_connector has SELECT, INSERT, UPDATE (and not DELETE)",
    ["INSERT", "SELECT", "UPDATE"].every((p) => privileges.includes(p)) && !privileges.includes("DELETE"),
    JSON.stringify(privileges)
  );

  await connector.query("BEGIN");
  await connector.query("SELECT set_config('app.tenant_id', $1, true)", [COMPANY_A]);

  const aRows = await connector.query(
    "SELECT company_id, sales_targets, version FROM public.company_playbook ORDER BY company_id"
  );
  console.log("Company A context sees rows:", JSON.stringify(aRows.rows));
  check(
    "Company A context sees only company A row",
    aRows.rows.length === 1 && aRows.rows[0].company_id === COMPANY_A,
    JSON.stringify(aRows.rows.map((r) => r.company_id))
  );

  const bDirect = await connector.query(
    "SELECT company_id FROM public.company_playbook WHERE company_id = $1",
    [COMPANY_B]
  );
  console.log("Company A context direct select of company B row count:", bDirect.rows.length);
  check(
    "Company A context cannot read company B row",
    bDirect.rows.length === 0,
    `rows=${bDirect.rows.length}`
  );

  const updateA = await connector.query(
    "UPDATE public.company_playbook SET sales_targets = 'A targets updated', version = version + 1, updated_at = now() WHERE company_id = $1 RETURNING version",
    [COMPANY_A]
  );
  console.log("Company A context update own row:", JSON.stringify(updateA.rows));
  check(
    "Company A context can update own row and version increments",
    updateA.rowCount === 1 && Number(updateA.rows[0].version) === 2,
    JSON.stringify(updateA.rows)
  );

  await connector.query("SAVEPOINT try_insert_b");
  let insertBlocked = false;
  let insertCode = "";
  try {
    await connector.query(
      `INSERT INTO public.company_playbook (company_id, sales_targets, product_terms, signoff_steps)
       VALUES ($1, 'x', 'y', 'z')`,
      [COMPANY_B]
    );
    await connector.query("ROLLBACK TO SAVEPOINT try_insert_b");
  } catch (err) {
    insertCode = err.code || "";
    insertBlocked = err.code === "42501";
    await connector.query("ROLLBACK TO SAVEPOINT try_insert_b");
  }
  console.log("Company A context insert for company B blocked:", insertBlocked, `code=${insertCode}`);
  check("Company A context cannot insert company B row", insertBlocked, `code=${insertCode}`);

  const updateB = await connector.query(
    "UPDATE public.company_playbook SET sales_targets = 'hacked' WHERE company_id = $1",
    [COMPANY_B]
  );
  console.log("Company A context update company B row count:", updateB.rowCount);
  check("Company A context cannot update company B row", updateB.rowCount === 0, `rowCount=${updateB.rowCount}`);

  await connector.query("ROLLBACK");

  // Verify the app's own upsert SQL works as the connector and increments version.
  await connector.query("BEGIN");
  await connector.query("SELECT set_config('app.tenant_id', $1, true)", [COMPANY_C]);
  const upsertSql = `
    INSERT INTO public.company_playbook
      (company_id, sales_targets, product_terms, signoff_steps, version, updated_at)
    VALUES
      (current_setting('app.tenant_id', true), COALESCE($1, ''), COALESCE($2, ''), COALESCE($3, ''), 1, now())
    ON CONFLICT (company_id) DO UPDATE SET
      sales_targets = COALESCE($1, public.company_playbook.sales_targets),
      product_terms = COALESCE($2, public.company_playbook.product_terms),
      signoff_steps = COALESCE($3, public.company_playbook.signoff_steps),
      version = public.company_playbook.version + 1,
      updated_at = now()
    RETURNING version
  `;
  const insertC = await connector.query(upsertSql, ["C targets", "C terms", "C steps"]);
  const updateC = await connector.query(upsertSql, ["C targets v2", null, null]);
  console.log(
    "Connector own-company upsert versions:",
    insertC.rows[0]?.version,
    updateC.rows[0]?.version
  );
  check(
    "Connector can upsert own company and version increments",
    Number(insertC.rows[0]?.version) === 1 && Number(updateC.rows[0]?.version) === 2,
    `versions=${insertC.rows[0]?.version},${updateC.rows[0]?.version}`
  );
  await connector.query("ROLLBACK");
} finally {
  await connector.end();
}

// --- Owner cleanup ---
const cleanup = new Client({ connectionString: ownerUrl });
await cleanup.connect();
try {
  await cleanup.query("BEGIN");
  for (const companyId of [COMPANY_A, COMPANY_B, COMPANY_C]) {
    await cleanup.query("SELECT set_config('app.tenant_id', $1, true)", [companyId]);
    await cleanup.query("DELETE FROM public.company_playbook WHERE company_id = $1", [companyId]);
  }
  await cleanup.query("COMMIT");
  console.log("Owner cleanup removed synthetic rows");
} finally {
  await cleanup.end();
}

const failed = checks.filter((c) => !c.ok);
console.log(`RLS verification: ${checks.length - failed.length}/${checks.length} checks passed`);
if (failed.length > 0) process.exit(1);
