import { Client } from "pg";
import * as fs from "fs";
import * as path from "path";

// Read .dev.vars for password
const devVars = fs.readFileSync(".dev.vars", "utf8");
const lines = devVars.trim().split("\n").filter(l => l.includes("=") && !l.startsWith("#"));
const vars: Record<string, string> = {};
for (const line of lines) {
  const [key, ...rest] = line.split("=");
  const val = rest.join("=").trim();
  vars[key.trim()] = val.replace(/^["']|["']$/g, "");
}

const password = vars["PASSWORD"] || "missing";
const hostname = "ep-billowing-breeze-bedjgiz3.c-9.us-east-2.aws.neon.tech";

// The 11 RLS tables (hard-coded as specified)
const tables = [
  "public.categories",
  "public.customers",
  "public.products",
  "public.orders",
  "public.order_items",
  "staging.flat_sales",
  "staging.orders_1nf",
  "staging.orders_2nf",
  "staging.order_items_1nf",
  "staging.order_items_2nf",
  "staging.products_2nf"
];

const orgs = ["matrix_org_a", "matrix_org_b", "demo"];

// Marker column per table - the column that stores the marker row
// The marker value format: MARKER_A_<table_name_without_schema> or MARKER_B_<table_name_without_schema>
interface MarkerDef {
  column: string;
}

const markers: MarkerDef[] = [
  // categories -> name column
  { column: "name" },
  // customers -> name column
  { column: "name" },
  // products -> name column
  { column: "name" },
  // orders -> order_id column
  { column: "order_id" },
  // order_items -> order_id column
  { column: "order_id" },
  // flat_sales -> order_id column
  { column: "order_id" },
  // orders_1nf -> order_id column
  { column: "order_id" },
  // orders_2nf -> order_id column
  { column: "order_id" },
  // order_items_1nf -> order_id column
  { column: "order_id" },
  // order_items_2nf -> order_id column
  { column: "order_id" },
  // products_2nf -> product_name column
  { column: "product_name" }
];

async function main() {
  const connectorUrl = `postgresql://step06_connector:${password}@${hostname}/neondb?sslmode=require&channel_binding=require`;

  // Results storage
  const countsAorB: Map<string, Map<string, number>> = new Map(); // org -> table -> count
  const noTenantCounts: Map<string, number> = new Map(); // table -> count
  const markerChecks: Array<{ table: string; org: string; markerAcount: number; markerBcount: number }> = [];

  console.log(`=== Running as step06_connector ===`);
  console.log();

  // ==========================================
  // Part 1: Inside forTenant for each org
  // ==========================================
  for (const orgId of orgs) {
    console.log(`========== ${orgId} (inside forTenant) ==========`);

    const client = new Client({ connectionString: connectorUrl });
    await client.connect();

    try {
      // Set the tenant context
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

      // Count rows on each table (RLS will filter by app.tenant_id)
      for (const t of tables) {
        try {
          const r = await client.query(`SELECT COUNT(*) FROM ${t}`);
          const count = parseInt(r.rows[0].count);
          countsAorB.set(orgId, new Map<string, number>(countsAorB.get(orgId) || new Map()));
          countsAorB.get(orgId)!.set(t, count);
          console.log(`  ${t}: ${count}`);
        } catch (e: any) {
          console.log(`  ${t}: ERROR - ${e.message.split("\n")[0]}`);
        }
      }

      // Marker checks for this org
      for (let m = 0; m < markers.length; m++) {
        const mdef = markers[m];
        const table = tables[m];
        // The marker value format: MARKER_A_<table_name_without_schema> or MARKER_B_<table_name_without_schema>
        const tableShort = table.split(".")[1]; // Remove schema prefix
        const markerAValue = `MARKER_A_${tableShort}`;
        const markerBValue = `MARKER_B_${tableShort}`;

        // Build query based on column type
        let markerQuery: string;
        if (mdef.column === "name") {
          markerQuery = `SELECT COUNT(*) FROM ${table} WHERE ${mdef.column} = $1`;
        } else if (mdef.column === "order_id") {
          markerQuery = `SELECT COUNT(*) FROM ${table} WHERE ${mdef.column} = $1`;
        } else if (mdef.column === "product_name") {
          markerQuery = `SELECT COUNT(*) FROM ${table} WHERE ${mdef.column} = $1`;
        } else {
          markerQuery = `SELECT COUNT(*) FROM ${table} WHERE ${mdef.column} = $1`;
        }

        try {
          const rA = await client.query(markerQuery, [markerAValue]);
          const countA = parseInt(rA.rows[0].count);

          const rB = await client.query(markerQuery, [markerBValue]);
          const countB = parseInt(rB.rows[0].count);

          markerChecks.push({
            table,
            org: orgId,
            markerAcount: countA,
            markerBcount: countB
          });

          console.log(`  marker ${mdef.column} A (${markerAValue}): ${countA}`);
          console.log(`  marker ${mdef.column} B (${markerBValue}): ${countB}`);
        } catch (e: any) {
          console.log(`  marker ${mdef.column} ERROR - ${e.message.split("\n")[0]}`);
          markerChecks.push({
            table,
            org: orgId,
            markerAcount: -1,
            markerBcount: -1
          });
        }
      }

      await client.query("ROLLBACK");
    } catch (e: any) {
      console.error(`  Failed for ${orgId}:`, e.message);
    } finally {
      try {
        await client.end();
      } catch (_) {}
    }
  }

  console.log();
  console.log("========================================");
  console.log("Part 2: No tenant set (plain connector client)");
  console.log("========================================");

  // ==========================================
  // Part 2: With NO tenant set (plain client)
  // ==========================================
  const plainClient = new Client({ connectionString: connectorUrl });
  await plainClient.connect();

  try {
    console.log("\nCounts with no set_config (should all be 0):");
    for (const t of tables) {
      try {
        const r = await plainClient.query(`SELECT COUNT(*) FROM ${t}`);
        const count = parseInt(r.rows[0].count);
        noTenantCounts.set(t, count);
        console.log(`  ${t}: ${count}`);
      } catch (e: any) {
        console.log(`  ${t}: ERROR - ${e.message.split("\n")[0]}`);
        noTenantCounts.set(t, -1);
      }
    }
  } catch (e: any) {
    console.error("Plain client connection failed:", e.message);
  } finally {
    try {
      await plainClient.end();
    } catch (_) {}
  }

  console.log();
  console.log("=================================================");
  console.log("Part 3: Summary - 11x3 count table (org x table)");
  console.log("=================================================");

  // Print the 11x3 table
  console.log("Table \\ Org | matrix_org_a | matrix_org_b | demo");
  console.log("-----------|------------|------------|------");
  for (const t of tables) {
    const row = [t,
      countsAorB.get("matrix_org_a")?.get(t) ?? "ERROR",
      countsAorB.get("matrix_org_b")?.get(t) ?? "ERROR",
      noTenantCounts.get(t) !== undefined ? noTenantCounts.get(t) : "ERROR"];
    console.log(row.map(v => String(v).padEnd(10)).join(" | "));
  }

  console.log();
  console.log("=========================================");
  console.log("Part 4: Marker check results");
  console.log("=========================================");

  // Print marker check table
  // The marker validation is org-aware:
  // - For matrix_org_a: MARKER_A count should be 1, MARKER_B count should be 0
  // - For matrix_org_b: MARKER_B count should be 1, MARKER_A count should be 0
  // - For demo: both MARKER_A and MARKER_B counts should be 0
  console.log("Table | Org | MARKER_A count | MARKER_B count | A PASS | B PASS");
  console.log("-------|-----|----------------|----------------|--------|--------");
  for (const mc of markerChecks) {
    let aPass: string, bPass: string;
    if (mc.org === "matrix_org_a") {
      // For org A: A's marker should be 1, B's marker should be 0
      aPass = mc.markerAcount === 1 ? "PASS" : `FAIL(${mc.markerAcount})`;
      bPass = mc.markerBcount === 0 ? "PASS" : `FAIL(${mc.markerBcount})`;
    } else if (mc.org === "matrix_org_b") {
      // For org B: B's marker should be 1, A's marker should be 0
      aPass = mc.markerAcount === 0 ? "PASS" : `FAIL(${mc.markerAcount})`;
      bPass = mc.markerBcount === 1 ? "PASS" : `FAIL(${mc.markerBcount})`;
    } else {
      // For demo: both markers should be 0
      aPass = mc.markerAcount === 0 ? "PASS" : `FAIL(${mc.markerAcount})`;
      bPass = mc.markerBcount === 0 ? "PASS" : `FAIL(${mc.markerBcount})`;
    }
    console.log(`${mc.table} | ${mc.org} | ${mc.markerAcount} | ${mc.markerBcount} | ${aPass} | ${bPass}`);
  }

  console.log();
  console.log("=========================================");
  console.log("Part 5: Generate data-matrix-fixture.json");
  console.log("=========================================");

  // Build the fixture JSON from queried counts
  const fixture: any = {
    fixture: {
      matrix_org_a: {},
      matrix_org_b: {}
    }
  };

  // Add counts from the matrix_org_a and matrix_org_b queries
  if (countsAorB.get("matrix_org_a")) {
    fixture.fixture.matrix_org_a = Object.fromEntries(
      countsAorB.get("matrix_org_a")!.entries()
    );
  }
  if (countsAorB.get("matrix_org_b")) {
    fixture.fixture.matrix_org_b = Object.fromEntries(
      countsAorB.get("matrix_org_b")!.entries()
    );
  }

  // Add markers for each org
  fixture.fixture.matrix_org_a!.markers = {};
  fixture.fixture.matrix_org_b!.markers = {};

  // For each table, determine the marker values
  for (let i = 0; i < tables.length; i++) {
    const table = tables[i];
    const m = markers[i];
    const tableShort = table.split(".")[1];

    // For matrix_org_a markers: the marker column value is MARKER_A_<table_short>
    fixture.fixture.matrix_org_a!.markers![tableShort] = {
      column: m.column,
      name: `MARKER_A_${tableShort}`
    };

    // For matrix_org_b markers: the marker column value is MARKER_B_<table_short>
    fixture.fixture.matrix_org_b!.markers![tableShort] = {
      column: m.column,
      name: `MARKER_B_${tableShort}`
    };
  }

  // Print the generated fixture
  console.log("\nGenerated data-matrix-fixture.json:");
  console.log(JSON.stringify(fixture, null, 2));

  // Write to file
  const fixturePath = path.join("scripts", "data-matrix-fixture.json");
  fs.writeFileSync(fixturePath, JSON.stringify(fixture, null, 2));
  console.log(`\nWritten to ${fixturePath}`);

  // ==========================================
  // Validation: Check exit conditions
  // ==========================================
  console.log();
  console.log("=========================================");
  console.log("VALIDATION");
  console.log("=========================================");

  let exitCode = 0;

  // Check: Any A count equals the B count?
  const orgAcounts = countsAorB.get("matrix_org_a");
  const orgBcounts = countsAorB.get("matrix_org_b");
  if (orgAcounts && orgBcounts) {
    for (const t of tables) {
      const a = orgAcounts.get(t) ?? 0;
      const b = orgBcounts.get(t) ?? 0;
      if (a === b) {
        console.log(`FAIL: ${t} - A count (${a}) equals B count (${b})`);
        exitCode = 1;
      }
    }
  }

  // Check: No-tenant counts are all 0?
  for (const t of tables) {
    const c = noTenantCounts.get(t) ?? -1;
    if (c !== 0) {
      console.log(`FAIL: ${t} - no-tenant count is ${c}, expected 0`);
      exitCode = 1;
    }
  }

  // Check: Marker checks - org-aware validation
  for (const mc of markerChecks) {
    if (mc.org === "matrix_org_a") {
      // For org A: A's marker should be 1, B's marker should be 0
      if (mc.markerAcount !== 1) {
        console.log(`FAIL: ${mc.table} ${mc.org} - MARKER_A count should be 1, got ${mc.markerAcount}`);
        exitCode = 1;
      }
      if (mc.markerBcount !== 0) {
        console.log(`FAIL: ${mc.table} ${mc.org} - MARKER_B count should be 0, got ${mc.markerBcount}`);
        exitCode = 1;
      }
    } else if (mc.org === "matrix_org_b") {
      // For org B: B's marker should be 1, A's marker should be 0
      if (mc.markerAcount !== 0) {
        console.log(`FAIL: ${mc.table} ${mc.org} - MARKER_A count should be 0, got ${mc.markerAcount}`);
        exitCode = 1;
      }
      if (mc.markerBcount !== 1) {
        console.log(`FAIL: ${mc.table} ${mc.org} - MARKER_B count should be 1, got ${mc.markerBcount}`);
        exitCode = 1;
      }
    } else {
      // For demo: both markers should be 0
      if (mc.markerAcount !== 0) {
        console.log(`FAIL: ${mc.table} ${mc.org} - MARKER_A count should be 0, got ${mc.markerAcount}`);
        exitCode = 1;
      }
      if (mc.markerBcount !== 0) {
        console.log(`FAIL: ${mc.table} ${mc.org} - MARKER_B count should be 0, got ${mc.markerBcount}`);
        exitCode = 1;
      }
    }
  }

  console.log();
  console.log(`Exit code: ${exitCode}`);
  process.exit(exitCode);
}

main().catch(e => {
  console.error("Unhandled error:", e);
  process.exit(1);
});