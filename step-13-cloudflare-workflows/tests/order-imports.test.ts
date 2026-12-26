import { describe, it, expect, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  parseImportCsv,
  runBulkImportOrders,
  runGetImportStatus,
  formatImportStatusText,
  deriveImportStatus,
  handleOrderImportQueueBatch,
  orderIdForImportRow,
  FINAL_ATTEMPT_ROW_ERROR,
  NOT_FOUND_ROW_ERROR,
  CSV_BAD_HEADER_ERROR,
  CSV_TOO_LARGE_ERROR,
  CSV_TOO_MANY_ROWS_ERROR,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_ROWS,
  type ImportConsumerOptions,
  type OrderImportMessage,
} from "../src/order-imports";
import { TenantRouter } from "../src/tenant-router";

/**
 * Unit tests for the bulk order import producer, consumer and status tool.
 * Postgres is represented by an in-memory fake that understands the exact
 * parameterized queries used by src/order-imports.ts, including transaction
 * and savepoint rollback semantics. Real Neon is never contacted.
 */

type Row = Record<string, any>;

class FakeDb {
  orders: Row[] = [];
  order_items: Row[] = [];
  order_imports: Row[] = [];
  order_import_rows: Row[] = [];
  customers: Row[] = [];
  products: Row[] = [];
  queries: string[] = [];
  insertOrderAttempts = 0;
  beforeOrderInsert: ((params: any[]) => void) | null = null;
  private savepoint: ReturnType<FakeDb["snapshot"]> | null = null;

  snapshot() {
    return structuredClone({
      orders: this.orders,
      order_items: this.order_items,
      order_imports: this.order_imports,
      order_import_rows: this.order_import_rows,
      customers: this.customers,
      products: this.products,
    });
  }

  restore(snap: ReturnType<FakeDb["snapshot"]>) {
    this.orders = snap.orders;
    this.order_items = snap.order_items;
    this.order_imports = snap.order_imports;
    this.order_import_rows = snap.order_import_rows;
    this.customers = snap.customers;
    this.products = snap.products;
  }

  client = {
    query: async (sql: string, params: any[] = []) => this.query(sql, params),
  } as any;

  async query(sql: string, params: any[] = []): Promise<{ rows: Row[]; rowCount: number }> {
    this.queries.push(sql);
    const s = sql.replace(/\s+/g, " ").trim().toLowerCase();

    if (s === "savepoint import_row") {
      this.savepoint = this.snapshot();
      return { rows: [], rowCount: 0 };
    }
    if (s === "rollback to savepoint import_row") {
      if (!this.savepoint) throw new Error("no savepoint");
      this.restore(this.savepoint);
      return { rows: [], rowCount: 0 };
    }
    if (s === "release savepoint import_row") {
      this.savepoint = null;
      return { rows: [], rowCount: 0 };
    }

    if (s.includes("insert into public.order_imports")) {
      this.order_imports.push({
        org_id: params[0],
        import_id: params[1],
        created_by: params[2],
        status: "queued",
        total_rows: Number(params[3]),
        refusal_reason: null,
      });
      return { rows: [], rowCount: 1 };
    }

    if (s.includes("insert into public.order_import_rows")) {
      let count = 0;
      for (let i = 0; i + 6 < params.length; i += 7) {
        this.order_import_rows.push({
          org_id: params[i],
          import_id: params[i + 1],
          row_number: Number(params[i + 2]),
          status: "pending",
          customer_id: params[i + 3],
          order_date: params[i + 4],
          product_id: params[i + 5],
          quantity: params[i + 6],
          order_id: null,
          error: null,
        });
        count++;
      }
      return { rows: [], rowCount: count };
    }

    if (s.includes("select created_by from public.order_imports")) {
      const rows = this.order_imports
        .filter((r) => r.org_id === params[0] && r.import_id === params[1])
        .map((r) => ({ created_by: r.created_by }));
      return { rows, rowCount: rows.length };
    }

    if (s.includes("select status, created_by from public.order_imports")) {
      const rows = this.order_imports
        .filter((r) => r.org_id === params[0] && r.import_id === params[1])
        .map((r) => ({ status: r.status, created_by: r.created_by }));
      return { rows, rowCount: rows.length };
    }

    if (s.includes("select import_id, created_by, status, total_rows, refusal_reason from public.order_imports")) {
      const rows = this.order_imports
        .filter(
          (r) =>
            r.org_id === params[0] &&
            r.import_id === params[1] &&
            r.created_by === params[2]
        )
        .map((r) => ({
          import_id: r.import_id,
          created_by: r.created_by,
          status: r.status,
          total_rows: r.total_rows,
          refusal_reason: r.refusal_reason,
        }));
      return { rows, rowCount: rows.length };
    }

    if (s.includes("update public.order_imports set status = 'failed', refusal_reason = $3")) {
      let rowCount = 0;
      for (const r of this.order_imports) {
        if (r.org_id === params[0] && r.import_id === params[1]) {
          r.status = "failed";
          r.refusal_reason = params[2];
          rowCount++;
        }
      }
      return { rows: [], rowCount };
    }

    if (s.includes("update public.order_imports set status = 'refused'")) {
      let rowCount = 0;
      for (const r of this.order_imports) {
        if (
          r.org_id === params[0] &&
          r.import_id === params[1] &&
          r.created_by === params[2]
        ) {
          r.status = "refused";
          r.refusal_reason = params[3];
          rowCount++;
        }
      }
      return { rows: [], rowCount };
    }

    if (s.includes("update public.order_imports set status = case when status = 'refused'")) {
      let rowCount = 0;
      for (const r of this.order_imports) {
        if (r.org_id === params[0] && r.import_id === params[1]) {
          if (r.status !== "refused") {
            r.status = "failed";
            r.refusal_reason = r.refusal_reason ?? params[2];
          }
          rowCount++;
        }
      }
      return { rows: [], rowCount };
    }

    if (s.includes("update public.order_imports set updated_at = now()")) {
      let rowCount = 0;
      for (const r of this.order_imports) {
        if (r.org_id === params[0] && r.import_id === params[1]) rowCount++;
      }
      return { rows: [], rowCount };
    }

    if (s.includes("update public.order_import_rows set status = 'failed'") && s.includes("any($3::int[])")) {
      const rowNumbers = (params[2] as number[]).map(Number);
      let rowCount = 0;
      for (const r of this.order_import_rows) {
        if (
          r.org_id === params[0] &&
          r.import_id === params[1] &&
          r.status === "pending" &&
          rowNumbers.includes(Number(r.row_number))
        ) {
          r.status = "failed";
          r.error = params[3];
          rowCount++;
        }
      }
      return { rows: [], rowCount };
    }

    if (s.includes("update public.order_import_rows set status = 'failed'") && s.includes("row_number = $3")) {
      let rowCount = 0;
      for (const r of this.order_import_rows) {
        if (
          r.org_id === params[0] &&
          r.import_id === params[1] &&
          Number(r.row_number) === Number(params[2]) &&
          r.status === "pending"
        ) {
          r.status = "failed";
          r.error = params[3];
          rowCount++;
        }
      }
      return { rows: [], rowCount };
    }

    if (s.includes("update public.order_import_rows set status = 'failed'") && s.includes("error = $3")) {
      let rowCount = 0;
      for (const r of this.order_import_rows) {
        if (r.org_id === params[0] && r.import_id === params[1] && r.status === "pending") {
          r.status = "failed";
          r.error = params[2];
          rowCount++;
        }
      }
      return { rows: [], rowCount };
    }

    if (s.includes("update public.order_import_rows set status = 'done'")) {
      let rowCount = 0;
      for (const r of this.order_import_rows) {
        if (
          r.org_id === params[0] &&
          r.import_id === params[1] &&
          Number(r.row_number) === Number(params[2]) &&
          r.status === "pending"
        ) {
          r.status = "done";
          r.order_id = params[3];
          r.error = null;
          rowCount++;
        }
      }
      return { rows: [], rowCount };
    }

    if (s.includes("select status, order_id from public.order_import_rows")) {
      const rows = this.order_import_rows
        .filter(
          (r) =>
            r.org_id === params[0] &&
            r.import_id === params[1] &&
            Number(r.row_number) === Number(params[2])
        )
        .map((r) => ({ status: r.status, order_id: r.order_id }));
      return { rows, rowCount: rows.length };
    }

    if (s.includes("select customer_id from public.customers")) {
      const rows = this.customers
        .filter((r) => r.org_id === params[0] && String(r.customer_id) === String(params[1]))
        .map((r) => ({ customer_id: r.customer_id }));
      return { rows, rowCount: rows.length };
    }

    if (s.includes("select product_id, list_price from public.products")) {
      const rows = this.products
        .filter((r) => r.org_id === params[0] && String(r.product_id) === String(params[1]))
        .map((r) => ({ product_id: r.product_id, list_price: r.list_price }));
      return { rows, rowCount: rows.length };
    }

    if (s.includes("insert into public.orders")) {
      this.insertOrderAttempts++;
      if (this.beforeOrderInsert) this.beforeOrderInsert(params);
      const [orgId, orderId, orderDate, customerId] = params;
      const exists = this.orders.some((o) => o.org_id === orgId && o.order_id === orderId);
      if (exists) return { rows: [], rowCount: 0 };
      this.orders.push({
        org_id: orgId,
        order_id: orderId,
        order_date: orderDate,
        customer_id: customerId,
      });
      return { rows: [{ order_id: orderId }], rowCount: 1 };
    }

    if (s.includes("insert into public.order_items")) {
      const [orgId, orderId, productId, quantity, unitPrice] = params;
      const exists = this.order_items.some(
        (i) => i.org_id === orgId && i.order_id === orderId && String(i.product_id) === String(productId)
      );
      if (exists) return { rows: [], rowCount: 0 };
      this.order_items.push({
        org_id: orgId,
        order_id: orderId,
        product_id: productId,
        quantity: Number(quantity),
        unit_price: unitPrice,
      });
      return { rows: [], rowCount: 1 };
    }

    if (s.includes("from public.orders o join public.order_items oi")) {
      const [orgId, orderId, customerId, orderDate, productId, quantity] = params;
      const order = this.orders.find(
        (o) =>
          o.org_id === orgId &&
          o.order_id === orderId &&
          String(o.customer_id) === String(customerId) &&
          String(o.order_date) === String(orderDate)
      );
      const item = order
        ? this.order_items.find(
            (i) =>
              i.org_id === orgId &&
              i.order_id === orderId &&
              String(i.product_id) === String(productId) &&
              Number(i.quantity) === Number(quantity)
          )
        : undefined;
      const rows = order && item ? [{ "?column?": 1 }] : [];
      return { rows, rowCount: rows.length };
    }

    if (s.includes("as total") && s.includes("filter (where status = 'done')")) {
      const matching = this.order_import_rows.filter(
        (r) => r.org_id === params[0] && r.import_id === params[1]
      );
      const row = {
        total: matching.length,
        done: matching.filter((r) => r.status === "done").length,
        failed: matching.filter((r) => r.status === "failed").length,
        pending: matching.filter((r) => r.status === "pending").length,
      };
      return { rows: [row], rowCount: 1 };
    }

    if (s.includes("select row_number, error from public.order_import_rows")) {
      const rows = this.order_import_rows
        .filter(
          (r) =>
            r.org_id === params[0] &&
            r.import_id === params[1] &&
            r.status === "failed"
        )
        .sort((a, b) => Number(a.row_number) - Number(b.row_number))
        .slice(0, 20)
        .map((r) => ({ row_number: r.row_number, error: r.error }));
      return { rows, rowCount: rows.length };
    }

    throw new Error(`FakeDb does not understand query: ${s}`);
  }
}

const router = new TenantRouter({
  HYPERDRIVE: { connectionString: "postgres://placeholder/placeholder" },
  HYPERDRIVE_ENTERPRISE: { connectionString: "postgres://placeholder/placeholder" },
} as any);

const baseCtx = {
  orgId: "org_acme",
  userId: "user_admin",
  role: "admin",
  tier: "shared" as const,
  requestId: "req-1",
};

const HEADER = "customer_id,order_date,product_id,quantity";

function makeCsv(rows: string[]): string {
  return [HEADER, ...rows].join("\n");
}

function makeQueue() {
  const batches: OrderImportMessage[][] = [];
  const queue = {
    sendBatch: async (messages: Array<{ body: OrderImportMessage }>) => {
      batches.push(messages.map((m) => m.body));
    },
  };
  return { queue, batches };
}

function makeEnv(queue?: any, db?: FakeDb) {
  return {
    DB: {},
    HYPERDRIVE: { connectionString: "postgres://placeholder/placeholder" },
    HYPERDRIVE_ENTERPRISE: { connectionString: "postgres://placeholder/placeholder" },
    ORDER_IMPORTS: queue,
  } as any;
}

function makeTenantRunner(db: FakeDb) {
  return async (_ctx: any, fn: (client: any) => Promise<any>) => {
    const snapshot = db.snapshot();
    try {
      return await fn(db.client);
    } catch (err) {
      db.restore(snapshot);
      throw err;
    }
  };
}

function toolDeps(db: FakeDb) {
  return { runInTenant: makeTenantRunner(db) };
}

function consumerOptions(
  db: FakeDb,
  membership: { role: string } | null | (() => { role: string } | null) = { role: "member" }
): ImportConsumerOptions {
  return {
    checkMembership: async () => (typeof membership === "function" ? membership() : membership),
    getTier: async () => "shared" as const,
    runInTenant: (_env, ctx, fn) => makeTenantRunner(db)(ctx, fn),
  };
}

async function startImport(
  db: FakeDb,
  rows: string[],
  ctx = baseCtx
): Promise<{ importId: string; messages: OrderImportMessage[]; result: any }> {
  const { queue, batches } = makeQueue();
  const result = await runBulkImportOrders(
    makeEnv(queue, db),
    ctx,
    router,
    makeCsv(rows),
    toolDeps(db)
  );
  const importId = result.structuredContent?.importId as string;
  return { importId, messages: batches.flat(), result };
}

function seedCustomerAndProduct(db: FakeDb, orgId = "org_acme") {
  db.customers.push({ org_id: orgId, customer_id: "101", name: "Acme Customer" });
  db.customers.push({ org_id: orgId, customer_id: "102", name: "Second Customer" });
  db.products.push({ org_id: orgId, product_id: "42", list_price: "19.99" });
}

function messageFor(
  importId: string,
  rows: OrderImportMessage["rows"],
  overrides: Partial<OrderImportMessage> = {}
): OrderImportMessage {
  return {
    orgId: "org_acme",
    userId: "user_admin",
    requestId: "req-1",
    importId,
    batchIndex: 0,
    rows,
    ...overrides,
  };
}

function queueMessage(body: unknown, attempts: number) {
  const calls = { ack: 0, retry: 0 };
  return {
    message: {
      body,
      attempts,
      ack() {
        calls.ack++;
      },
      retry() {
        calls.retry++;
      },
    },
    calls,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CSV parsing and limits", () => {
  it("accepts a valid CSV with BOM and CRLF line endings", () => {
    const parsed = parseImportCsv(
      `\uFEFF${HEADER}\r\n101,2024-03-15,42,2\r\n102,2024-03-16,42,10\r\n`
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.rows).toEqual([
      { rowNumber: 2, customerId: "101", orderDate: "2024-03-15", productId: "42", quantity: "2" },
      { rowNumber: 3, customerId: "102", orderDate: "2024-03-16", productId: "42", quantity: "10" },
    ]);
  });

  it("rejects an invalid header and an empty CSV", () => {
    const badHeader = parseImportCsv("id,date,product,qty\n1,2024-01-01,2,3");
    expect(badHeader).toEqual({ ok: false, error: CSV_BAD_HEADER_ERROR });

    const empty = parseImportCsv(HEADER);
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error).toMatch(/no data rows/i);
  });

  it("accepts 500 data rows and rejects 501", () => {
    const rows = Array.from({ length: 500 }, (_, i) => `${101 + i},2024-01-01,42,1`);
    const ok = parseImportCsv(makeCsv(rows));
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.rows).toHaveLength(IMPORT_MAX_ROWS);
      expect(ok.rows[499].rowNumber).toBe(501);
    }

    const tooMany = parseImportCsv(makeCsv([...rows, "101,2024-01-01,42,1"]));
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) expect(tooMany.error).toContain(CSV_TOO_MANY_ROWS_ERROR);
  });

  it("rejects CSV larger than 100 KB by UTF-8 byte length", () => {
    const huge = makeCsv([`${"1".repeat(IMPORT_MAX_BYTES)},2024-01-01,42,1`]);
    const parsed = parseImportCsv(huge);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toContain(CSV_TOO_LARGE_ERROR);
  });

  it("flags rows with the wrong column count for the consumer and rejects unterminated quotes", () => {
    const parsed = parseImportCsv(makeCsv(["101,2024-01-01,42,1,extra", "101,2024-01-01,42"]));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.rows[0].rowError).toMatch(/exactly 4 columns/i);
    expect(parsed.rows[1].rowError).toMatch(/exactly 4 columns/i);

    const unterminated = parseImportCsv(`${HEADER}\n101,"2024-01-01,42,1`);
    expect(unterminated.ok).toBe(false);
    if (!unterminated.ok) expect(unterminated.error).toMatch(/unterminated/i);
  });
});

describe("bulk_import_orders producer", () => {
  it("records the import and rows in Neon and enqueues batches of 50 with the tenant envelope", async () => {
    const db = new FakeDb();
    const rows = Array.from({ length: 120 }, (_, i) => `101,2024-01-${String((i % 28) + 1).padStart(2, "0")},42,1`);
    const { queue, batches } = makeQueue();

    const result = await runBulkImportOrders(
      makeEnv(queue, db),
      baseCtx,
      router,
      makeCsv(rows),
      toolDeps(db)
    );

    expect(result.isError).toBeFalsy();
    const importId = result.structuredContent!.importId;
    expect(importId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.structuredContent).toEqual({
      importId,
      totalRows: 120,
      batchesQueued: 3,
      status: "queued",
    });
    expect(result.content[0].text).toContain(importId);

    expect(db.order_imports).toHaveLength(1);
    expect(db.order_imports[0]).toMatchObject({
      org_id: "org_acme",
      import_id: importId,
      created_by: "user_admin",
      status: "queued",
      total_rows: 120,
    });
    expect(db.order_import_rows).toHaveLength(120);
    expect(db.order_import_rows[0]).toMatchObject({ row_number: 2, status: "pending", customer_id: "101" });
    expect(db.order_import_rows[119]).toMatchObject({ row_number: 121, status: "pending" });

    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(3);
    expect(batches[0].map((m) => m.rows.length)).toEqual([50, 50, 20]);
    expect(batches[0].map((m) => m.batchIndex)).toEqual([0, 1, 2]);
    for (const m of batches[0]) {
      expect(m.orgId).toBe("org_acme");
      expect(m.userId).toBe("user_admin");
      expect(m.requestId).toBe("req-1");
      expect(m.importId).toBe(importId);
    }
    expect(batches[0][2].rows[0].rowNumber).toBe(102);
  });

  it("rejects bad CSV before touching the database or queue", async () => {
    const db = new FakeDb();
    const { queue, batches } = makeQueue();
    const result = await runBulkImportOrders(
      makeEnv(queue, db),
      baseCtx,
      router,
      "wrong,header\n1,2",
      toolDeps(db)
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(CSV_BAD_HEADER_ERROR);
    expect(db.order_imports).toHaveLength(0);
    expect(batches).toHaveLength(0);
  });

  it("marks the import and rows failed when enqueueing fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = new FakeDb();
    const failingQueue = {
      sendBatch: async () => {
        throw new Error("queue down");
      },
    };
    const result = await runBulkImportOrders(
      makeEnv(failingQueue, db),
      baseCtx,
      router,
      makeCsv(["101,2024-01-01,42,1", "102,2024-01-02,42,2"]),
      toolDeps(db)
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/could not queue import/i);
    expect(db.order_imports).toHaveLength(1);
    expect(db.order_imports[0].status).toBe("failed");
    expect(db.order_import_rows.every((r) => r.status === "failed" && /could not be queued/i.test(r.error))).toBe(true);
    expect(db.orders).toHaveLength(0);
    expect(errorSpy).toHaveBeenCalled();
  });
});

describe("order-imports consumer", () => {
  it("inserts valid orders with the full import ID in the order ID and records bad rows with reasons", async () => {
    const db = new FakeDb();
    seedCustomerAndProduct(db);
    const { importId } = await startImport(db, [
      "101,2024-03-15,42,2",
      "999,2024-03-15,42,1",
      "101,2024-02-30,42,1",
      "101,2024-03-15,42,0",
      "101,2024-03-15,42,1,extra",
    ]);
    const message = messageFor(importId, [
      { rowNumber: 2, customerId: "101", orderDate: "2024-03-15", productId: "42", quantity: "2" },
      { rowNumber: 3, customerId: "999", orderDate: "2024-03-15", productId: "42", quantity: "1" },
      { rowNumber: 4, customerId: "101", orderDate: "2024-02-30", productId: "42", quantity: "1" },
      { rowNumber: 5, customerId: "101", orderDate: "2024-03-15", productId: "42", quantity: "0" },
      {
        rowNumber: 6,
        customerId: "101",
        orderDate: "2024-03-15",
        productId: "42",
        quantity: "1",
        rowError: "Each row must have exactly 4 columns: customer_id,order_date,product_id,quantity",
      },
    ]);

    await handleOrderImportQueueBatch(
      { messages: [queueMessage(message, 1).message] },
      makeEnv(),
      consumerOptions(db, { role: "admin" })
    );

    const expectedOrderId = orderIdForImportRow(importId, 2);
    expect(expectedOrderId).toBe(`IMP-${importId}-2`);
    expect(db.orders).toEqual([
      { org_id: "org_acme", order_id: expectedOrderId, order_date: "2024-03-15", customer_id: "101" },
    ]);
    expect(db.order_items).toEqual([
      {
        org_id: "org_acme",
        order_id: expectedOrderId,
        product_id: "42",
        quantity: 2,
        unit_price: "19.99",
      },
    ]);

    const byRow = new Map(db.order_import_rows.map((r) => [Number(r.row_number), r]));
    expect(byRow.get(2)).toMatchObject({ status: "done", order_id: expectedOrderId, error: null });
    expect(byRow.get(3)).toMatchObject({ status: "failed", error: NOT_FOUND_ROW_ERROR });
    expect(byRow.get(4)).toMatchObject({ status: "failed" });
    expect(byRow.get(4).error).toMatch(/order_date must be a valid date/i);
    expect(byRow.get(5)).toMatchObject({ status: "failed" });
    expect(byRow.get(5).error).toMatch(/quantity must be an integer between 1 and 1000/i);
    expect(byRow.get(6)).toMatchObject({ status: "failed", error: message.rows[4].rowError });

    // Every order insert is wrapped in a savepoint.
    expect(db.queries.filter((q) => q === "SAVEPOINT import_row")).toHaveLength(2);
    expect(db.queries.filter((q) => q === "RELEASE SAVEPOINT import_row")).toHaveLength(2);
    expect(db.queries.filter((q) => q === "ROLLBACK TO SAVEPOINT import_row")).toHaveLength(1);
  });

  it("allows both admin and member roles", async () => {
    for (const role of ["admin", "member"]) {
      const db = new FakeDb();
      seedCustomerAndProduct(db);
      const ctx = { ...baseCtx, userId: "user_one" };
      const { importId } = await startImport(db, ["101,2024-03-15,42,1"], ctx);
      const message = messageFor(
        importId,
        [{ rowNumber: 2, customerId: "101", orderDate: "2024-03-15", productId: "42", quantity: "1" }],
        { userId: "user_one" }
      );
      await handleOrderImportQueueBatch(
        { messages: [queueMessage(message, 1).message] },
        makeEnv(),
        consumerOptions(db, { role })
      );
      expect(db.orders).toHaveLength(1);
      expect(db.order_import_rows[0].status).toBe("done");
    }
  });

  it("is idempotent when the same message is delivered twice", async () => {
    const db = new FakeDb();
    seedCustomerAndProduct(db);
    const { importId } = await startImport(db, ["101,2024-03-15,42,2"]);
    const message = messageFor(importId, [
      { rowNumber: 2, customerId: "101", orderDate: "2024-03-15", productId: "42", quantity: "2" },
    ]);

    const opts = consumerOptions(db);
    await handleOrderImportQueueBatch({ messages: [queueMessage(message, 1).message] }, makeEnv(), opts);
    expect(db.orders).toHaveLength(1);
    expect(db.order_items).toHaveLength(1);
    const insertAttemptsAfterFirst = db.insertOrderAttempts;

    await handleOrderImportQueueBatch({ messages: [queueMessage(message, 1).message] }, makeEnv(), opts);
    expect(db.orders).toHaveLength(1);
    expect(db.order_items).toHaveLength(1);
    expect(db.insertOrderAttempts).toBe(insertAttemptsAfterFirst);
    expect(db.order_import_rows[0].status).toBe("done");
  });

  it("marks a row done when its deterministic order is already recorded for that row", async () => {
    const db = new FakeDb();
    seedCustomerAndProduct(db);
    const { importId } = await startImport(db, ["101,2024-03-15,42,2"]);
    const orderId = orderIdForImportRow(importId, 2);
    db.orders.push({
      org_id: "org_acme",
      order_id: orderId,
      order_date: "2024-03-15",
      customer_id: "101",
    });
    db.order_items.push({
      org_id: "org_acme",
      order_id: orderId,
      product_id: "42",
      quantity: 2,
      unit_price: "19.99",
    });
    const message = messageFor(importId, [
      { rowNumber: 2, customerId: "101", orderDate: "2024-03-15", productId: "42", quantity: "2" },
    ]);

    await handleOrderImportQueueBatch(
      { messages: [queueMessage(message, 1).message] },
      makeEnv(),
      consumerOptions(db)
    );

    expect(db.orders).toHaveLength(1);
    expect(db.order_items).toHaveLength(1);
    expect(db.order_import_rows[0]).toMatchObject({ status: "done", order_id: orderId });
  });

  it("does not mark a row done when the deterministic order ID belongs to a different order", async () => {
    const db = new FakeDb();
    seedCustomerAndProduct(db);
    const { importId } = await startImport(db, ["101,2024-03-15,42,2"]);
    const orderId = orderIdForImportRow(importId, 2);
    db.orders.push({
      org_id: "org_acme",
      order_id: orderId,
      order_date: "2020-01-01",
      customer_id: "102",
    });

    const message = messageFor(importId, [
      { rowNumber: 2, customerId: "101", orderDate: "2024-03-15", productId: "42", quantity: "2" },
    ]);
    await handleOrderImportQueueBatch(
      { messages: [queueMessage(message, 1).message] },
      makeEnv(),
      consumerOptions(db)
    );

    expect(db.order_import_rows[0].status).toBe("failed");
    expect(db.order_import_rows[0].order_id).toBeNull();
    expect(db.orders).toHaveLength(1);
  });

  it("rolls back the whole message on a temporary error using a savepoint", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = new FakeDb();
    seedCustomerAndProduct(db);
    const { importId } = await startImport(db, [
      "101,2024-03-15,42,2",
      "102,2024-03-16,42,1",
    ]);
    // Fail the second order insert with a temporary PG error.
    db.beforeOrderInsert = (params) => {
      if (String(params[1]).endsWith("-3")) {
        const err = new Error("temporary failure") as Error & { code?: string };
        err.code = "57P01";
        throw err;
      }
    };

    const message = messageFor(importId, [
      { rowNumber: 2, customerId: "101", orderDate: "2024-03-15", productId: "42", quantity: "2" },
      { rowNumber: 3, customerId: "102", orderDate: "2024-03-16", productId: "42", quantity: "1" },
    ]);
    const opts = consumerOptions(db);

    const first = queueMessage(message, 1);
    await handleOrderImportQueueBatch({ messages: [first.message] }, makeEnv(), opts);

    expect(first.calls).toEqual({ ack: 0, retry: 1 });
    expect(db.orders).toHaveLength(0);
    expect(db.order_items).toHaveLength(0);
    expect(db.order_import_rows.every((r) => r.status === "pending")).toBe(true);
    expect(db.order_import_rows.every((r) => r.order_id === null)).toBe(true);
    expect(db.queries.filter((q) => q === "SAVEPOINT import_row")).toHaveLength(2);
    expect(db.queries.filter((q) => q === "ROLLBACK TO SAVEPOINT import_row")).toHaveLength(1);
    expect(db.order_imports[0].status).toBe("queued");
    expect(errorSpy).toHaveBeenCalled();
  });

  it("on the last attempt records unfinished rows as failed, then retries to reach the DLQ", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = new FakeDb();
    seedCustomerAndProduct(db);
    const { importId } = await startImport(db, [
      "101,2024-03-15,42,2",
      "102,2024-03-16,42,1",
    ]);
    db.beforeOrderInsert = () => {
      const err = new Error("still down") as Error & { code?: string };
      err.code = "08006";
      throw err;
    };

    const message = messageFor(importId, [
      { rowNumber: 2, customerId: "101", orderDate: "2024-03-15", productId: "42", quantity: "2" },
      { rowNumber: 3, customerId: "102", orderDate: "2024-03-16", productId: "42", quantity: "1" },
    ]);
    const opts = consumerOptions(db);

    // Attempt 3 of 4 (max_retries = 3) is not the last attempt: rows stay pending.
    const attempt3 = queueMessage(message, 3);
    await handleOrderImportQueueBatch({ messages: [attempt3.message] }, makeEnv(), opts);
    expect(attempt3.calls).toEqual({ ack: 0, retry: 1 });
    expect(db.order_import_rows.every((r) => r.status === "pending")).toBe(true);

    // Attempt 4 is the last attempt: rows are marked failed, then the message
    // is retried so Cloudflare moves it to the dead-letter queue.
    const attempt4 = queueMessage(message, 4);
    await handleOrderImportQueueBatch({ messages: [attempt4.message] }, makeEnv(), opts);
    expect(attempt4.calls).toEqual({ ack: 0, retry: 1 });
    expect(db.orders).toHaveLength(0);
    expect(db.order_import_rows.every((r) => r.status === "failed")).toBe(true);
    expect(db.order_import_rows.every((r) => r.error === FINAL_ATTEMPT_ROW_ERROR)).toBe(true);
    expect(db.order_imports[0].status).toBe("failed");
    expect(db.order_imports[0].refusal_reason).toBe(FINAL_ATTEMPT_ROW_ERROR);
    expect(errorSpy).toHaveBeenCalled();
  });

  it("refuses the import and writes no orders when the user was removed or lost the role", async () => {
    for (const scenario of [
      { membership: null, pattern: /no longer a member/i },
      { membership: { role: "guest" }, pattern: /not allowed to import/i },
    ]) {
      const db = new FakeDb();
      seedCustomerAndProduct(db);
      const { importId, messages } = await startImport(db, [
        "101,2024-03-15,42,2",
        "102,2024-03-16,42,1",
      ]);
      const result = queueMessage(messages[0], 1);
      await handleOrderImportQueueBatch(
        { messages: [result.message] },
        makeEnv(),
        consumerOptions(db, scenario.membership)
      );
      expect(result.calls).toEqual({ ack: 1, retry: 0 });
      expect(db.orders).toHaveLength(0);
      expect(db.order_items).toHaveLength(0);
      expect(db.order_imports[0].status).toBe("refused");
      expect(db.order_imports[0].refusal_reason).toMatch(scenario.pattern);
      expect(db.order_import_rows.every((r) => r.status === "failed")).toBe(true);
      expect(db.order_import_rows.every((r) => scenario.pattern.test(r.error))).toBe(true);
    }
  });

  it("refuses remaining batches mid-import when membership is removed", async () => {
    const db = new FakeDb();
    seedCustomerAndProduct(db);
    const rows = Array.from({ length: 60 }, () => "101,2024-03-15,42,1");
    const { importId, messages } = await startImport(db, rows);
    let membership: { role: string } | null = { role: "member" };

    await handleOrderImportQueueBatch(
      { messages: [queueMessage(messages[0], 1).message] },
      makeEnv(),
      consumerOptions(db, () => membership)
    );
    expect(db.orders).toHaveLength(50);

    membership = null;
    const second = queueMessage(messages[1], 1);
    await handleOrderImportQueueBatch({ messages: [second.message] }, makeEnv(), consumerOptions(db, () => membership));

    expect(second.calls).toEqual({ ack: 1, retry: 0 });
    // First batch's 50 orders stay; the remaining 10 rows are refused, not inserted.
    expect(db.orders).toHaveLength(50);
    expect(db.order_imports[0].status).toBe("refused");
    expect(db.order_import_rows.filter((r) => r.status === "done")).toHaveLength(50);
    expect(db.order_import_rows.filter((r) => r.status === "failed")).toHaveLength(10);
    expect(db.order_import_rows.some((r) => r.status === "pending")).toBe(false);
  });

  it("acknowledges malformed messages without processing", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = new FakeDb();
    const msg = queueMessage({ nope: true }, 1);
    await handleOrderImportQueueBatch({ messages: [msg.message] }, makeEnv(), consumerOptions(db));
    expect(msg.calls).toEqual({ ack: 1, retry: 0 });
    expect(db.orders).toHaveLength(0);
    expect(errorSpy).toHaveBeenCalled();
  });
});

describe("get_import_status", () => {
  it("computes counts from the row table, scopes to the signed-in user and summarizes failures", async () => {
    const db = new FakeDb();
    db.order_imports.push({
      org_id: "org_acme",
      import_id: "imp-1",
      created_by: "user_a",
      status: "queued",
      total_rows: 25,
      refusal_reason: null,
    });
    for (let i = 0; i < 25; i++) {
      const done = i < 4;
      db.order_import_rows.push({
        org_id: "org_acme",
        import_id: "imp-1",
        row_number: i + 2,
        status: done ? "done" : "failed",
        error: done ? null : `bad row ${i + 2}`,
        order_id: done ? `IMP-imp-1-${i + 2}` : null,
      });
    }

    const ctx = { ...baseCtx, userId: "user_a" };
    const result = await runGetImportStatus(makeEnv(), ctx, router, "imp-1", toolDeps(db));
    expect(result.found).toBe(true);
    if (!result.found) return;
    expect(result.report).toMatchObject({
      importId: "imp-1",
      status: "partial",
      totalRows: 25,
      rowsDone: 4,
      rowsFailed: 21,
      rowsPending: 0,
      finished: true,
      reason: null,
      failedRowsTruncated: true,
    });
    expect(result.report.failedRows).toHaveLength(20);
    expect(result.report.failedRows[0]).toEqual({ rowNumber: 6, reason: "bad row 6" });
    const text = formatImportStatusText(result.report);
    expect(text).toContain("finished (status: partial)");
    expect(text).toContain("25 total, 4 done, 21 failed, 0 pending");
    expect(text).toContain("showing 20 of 21");
    expect(text).toContain("and 1 more failed row(s) not shown");
    expect(text).toContain("Row 6: bad row 6");

    // Another user in the same company cannot see it.
    const otherUser = await runGetImportStatus(
      makeEnv(),
      { ...baseCtx, userId: "user_b" },
      router,
      "imp-1",
      toolDeps(db)
    );
    expect(otherUser).toEqual({ found: false, error: "Import not found." });

    // A user in another company cannot see it either.
    const otherOrg = await runGetImportStatus(
      makeEnv(),
      { ...baseCtx, orgId: "org_globex", userId: "user_a" },
      router,
      "imp-1",
      toolDeps(db)
    );
    expect(otherOrg).toEqual({ found: false, error: "Import not found." });
  });

  it("reports complete for a finished import with no failed rows (live regression)", async () => {
    const db = new FakeDb();
    db.order_imports.push({
      org_id: "org_acme",
      import_id: "imp-live",
      created_by: "user_a",
      status: "queued",
      total_rows: 8,
      refusal_reason: null,
    });
    for (let i = 0; i < 8; i++) {
      db.order_import_rows.push({
        org_id: "org_acme",
        import_id: "imp-live",
        row_number: i + 2,
        status: "done",
        error: null,
        order_id: `IMP-imp-live-${i + 2}`,
      });
    }

    const ctx = { ...baseCtx, userId: "user_a" };
    const result = await runGetImportStatus(makeEnv(), ctx, router, "imp-live", toolDeps(db));
    expect(result.found).toBe(true);
    if (!result.found) return;
    expect(result.report).toMatchObject({
      importId: "imp-live",
      status: "complete",
      totalRows: 8,
      rowsDone: 8,
      rowsFailed: 0,
      rowsPending: 0,
      finished: true,
      reason: null,
    });
    const text = formatImportStatusText(result.report);
    expect(text).toContain("finished (status: complete)");
    expect(text).toContain("8 total, 8 done, 0 failed, 0 pending");
    expect(text).toContain("No failed rows.");
  });

  it("reports queued before any row is processed and keeps failed imports as failed", async () => {
    const db = new FakeDb();
    db.order_imports.push(
      {
        org_id: "org_acme",
        import_id: "imp-new",
        created_by: "user_a",
        status: "queued",
        total_rows: 2,
        refusal_reason: null,
      },
      {
        org_id: "org_acme",
        import_id: "imp-failed",
        created_by: "user_a",
        status: "failed",
        total_rows: 2,
        refusal_reason: "Temporary processing error after retries; order was not imported.",
      }
    );
    db.order_import_rows.push(
      { org_id: "org_acme", import_id: "imp-new", row_number: 2, status: "pending", error: null, order_id: null },
      { org_id: "org_acme", import_id: "imp-new", row_number: 3, status: "pending", error: null, order_id: null },
      {
        org_id: "org_acme",
        import_id: "imp-failed",
        row_number: 2,
        status: "failed",
        error: "Temporary processing error after retries; order was not imported.",
        order_id: null,
      },
      {
        org_id: "org_acme",
        import_id: "imp-failed",
        row_number: 3,
        status: "failed",
        error: "Temporary processing error after retries; order was not imported.",
        order_id: null,
      }
    );

    const ctx = { ...baseCtx, userId: "user_a" };
    const queued = await runGetImportStatus(makeEnv(), ctx, router, "imp-new", toolDeps(db));
    expect(queued.found).toBe(true);
    if (queued.found) {
      expect(queued.report).toMatchObject({
        status: "queued",
        rowsDone: 0,
        rowsFailed: 0,
        rowsPending: 2,
        finished: false,
      });
      expect(formatImportStatusText(queued.report)).toContain("in progress (status: queued)");
    }

    const failed = await runGetImportStatus(makeEnv(), ctx, router, "imp-failed", toolDeps(db));
    expect(failed.found).toBe(true);
    if (failed.found) {
      expect(failed.report).toMatchObject({
        status: "failed",
        rowsDone: 0,
        rowsFailed: 2,
        rowsPending: 0,
        finished: true,
      });
      expect(formatImportStatusText(failed.report)).toContain("finished (status: failed)");
    }

    // A failed import with pending rows keeps its stored failed status and is
    // still unfinished, matching the previous finished rule.
    expect(deriveImportStatus("failed", 0, 1, 1)).toEqual({
      status: "failed",
      finished: false,
    });
  });

  it("reports unfinished imports until no rows are pending, and treats refused imports as finished", async () => {
    const db = new FakeDb();
    db.order_imports.push(
      {
        org_id: "org_acme",
        import_id: "imp-pending",
        created_by: "user_a",
        status: "queued",
        total_rows: 2,
        refusal_reason: null,
      },
      {
        org_id: "org_acme",
        import_id: "imp-refused",
        created_by: "user_a",
        status: "refused",
        total_rows: 1,
        refusal_reason: "User is no longer a member of this company.",
      }
    );
    db.order_import_rows.push(
      { org_id: "org_acme", import_id: "imp-pending", row_number: 2, status: "done", error: null, order_id: "IMP-imp-pending-2" },
      { org_id: "org_acme", import_id: "imp-pending", row_number: 3, status: "pending", error: null, order_id: null },
      { org_id: "org_acme", import_id: "imp-refused", row_number: 2, status: "pending", error: null, order_id: null }
    );

    const ctx = { ...baseCtx, userId: "user_a" };
    const pending = await runGetImportStatus(makeEnv(), ctx, router, "imp-pending", toolDeps(db));
    expect(pending.found).toBe(true);
    if (pending.found) {
      expect(pending.report).toMatchObject({
        status: "processing",
        rowsDone: 1,
        rowsFailed: 0,
        rowsPending: 1,
        finished: false,
      });
      expect(formatImportStatusText(pending.report)).toContain("in progress (status: processing)");
    }

    const refused = await runGetImportStatus(makeEnv(), ctx, router, "imp-refused", toolDeps(db));
    expect(refused.found).toBe(true);
    if (refused.found) {
      expect(refused.report.finished).toBe(true);
      expect(refused.report.status).toBe("refused");
      expect(refused.report.reason).toMatch(/no longer a member/i);
      expect(formatImportStatusText(refused.report)).toContain("Reason: User is no longer a member");
    }
  });
});

describe("step-13 queue configuration", () => {
  it("binds order-imports-13 as producer and consumer with max_batch_size 1, max_concurrency 2 and the order-imports-13-dlq DLQ", () => {
    const configPath = path.resolve(process.cwd(), "wrangler.jsonc");
    const text = readFileSync(configPath, "utf8");
    const queueNames = [...text.matchAll(/"queue":\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(text).toContain('"binding": "ORDER_IMPORTS"');
    expect(queueNames).toEqual(["order-imports-13", "order-imports-13"]);
    expect(text).toContain('"max_batch_size": 1');
    expect(text).toContain('"max_concurrency": 2');
    expect(text).toContain('"max_retries": 3');
    expect(text).toContain('"dead_letter_queue": "order-imports-13-dlq"');
    expect(text).not.toMatch(/"queue":\s*"order-imports"/);
    expect(text).not.toContain('"order-imports-dlq"');
  });
});
