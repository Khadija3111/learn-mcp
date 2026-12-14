import { Client } from 'pg';
import * as fs from 'fs';
import { listOrders } from '../src/list-orders';
import { forTenant } from '../src/db';

const devVars = fs.readFileSync('.dev.vars', 'utf8');
const lines = devVars.trim().split('\n').filter(l => l.includes('=') && !l.startsWith('#'));
const vars: Record<string, string> = {};
for (const line of lines) {
  const [key, ...rest] = line.split('=');
  const val = rest.join('=').trim();
  vars[key.trim()] = val.replace(/^['"]|['"]$/g, '');
}

const password = vars['PASSWORD'];
const connectorUrl = `postgresql://step06_connector:${password}@ep-billowing-breeze-bedjgiz3.c-9.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require`;

// Use the shared forTenant from src/db.ts
interface Env {
  HYPERDRIVE: { connectionString: string };
}

async function runPaginationTest(limit: number) {
  const env: Env = { HYPERDRIVE: { connectionString: connectorUrl } };

  console.log(`\n========== PAGE SIZE ${limit} ==========`);

  const expected = await forTenant(env, 'demo', async (c) => {
    const r = await c.query('SELECT COUNT(*) FROM public.orders WHERE org_id = $1', ['demo']);
    return parseInt(r.rows[0].count, 10);
  });
  console.log(`Expected total: ${expected}`);

  let allOrderIds = new Set<string>();
  let cursor: string | null = null;
  let pageNum = 0;
  let totalRows = 0;
  let duplicateCount = 0;
  let lastRow: any = null;
  let lastCursor: string | undefined;

  while (true) {
    pageNum++;
    const result = await forTenant(env, 'demo', async (c) => {
      return listOrders(c, 'demo', { limit, cursor: cursor ?? undefined });
    });

    console.log(`  Page ${pageNum}: ${result.data.length} rows, hasMore=${result.hasMore}`);
    if (pageNum === 1 && result.data.length > 0) {
      console.log(`  typeof order_date: ${typeof result.data[0].order_date}`);
      console.log(`  First row order_date: ${result.data[0].order_date}`);
    }

    for (const row of result.data) {
      if (allOrderIds.has(row.order_id)) {
        duplicateCount++;
        console.log(`  DUPLICATE: ${row.order_id}`);
      }
      allOrderIds.add(row.order_id);
    }
    totalRows += result.data.length;
    lastRow = result.data[result.data.length - 1];
    lastCursor = result.nextCursor;

    if (!result.hasMore) break;
    cursor = result.nextCursor ?? null;
  }

  const missingCount = expected - allOrderIds.size;

  console.log(`  Pages: ${pageNum}`);
  console.log(`  Total rows returned: ${totalRows}`);
  console.log(`  Unique orders: ${allOrderIds.size}`);
  console.log(`  Duplicates: ${duplicateCount}`);
  console.log(`  Missing: ${missingCount}`);

  if (lastRow && lastCursor) {
    const decoded = JSON.parse(Buffer.from(lastCursor, 'base64').toString());
    console.log(`  Last row: ${lastRow.order_id} (${lastRow.order_date})`);
    console.log(`  Next cursor decodes to: order_date=${decoded.order_date}, order_id=${decoded.order_id}`);
  }

  return { pages: pageNum, totalRows, unique: allOrderIds.size, duplicates: duplicateCount, missing: missingCount };
}

async function main() {
  console.log('Host:', new URL(connectorUrl).hostname);

  const sizes = [20, 7, 50];
  const results: Record<number, any> = {};

  for (const size of sizes) {
    results[size] = await runPaginationTest(size);
  }

  console.log('\n========== SUMMARY ==========');
  for (const size of sizes) {
    const r = results[size];
    console.log(`Size ${size}: pages=${r.pages}, total=${r.totalRows}, unique=${r.unique}, dupes=${r.duplicates}, missing=${r.missing} ${r.unique === 200 && r.duplicates === 0 && r.missing === 0 ? '✅' : '❌'}`);
  }

  const allPass = sizes.every(s => results[s].unique === 200 && results[s].duplicates === 0 && results[s].missing === 0);
  console.log(allPass ? '\nALL TESTS PASSED ✅' : '\nSOME TESTS FAILED ❌');
  process.exit(allPass ? 0 : 1);
}

main().catch(e => { console.error(e); process.exit(1); });