import { Client } from "pg";
import { drizzle } from "drizzle-orm/d1";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { member } from "./db-schema";
import { TenantRouter, forTenantWithRouter } from "./tenant-router";
import { newRequestId, TenantContext, Tier } from "./tenant";

/**
 * Bulk order import via Cloudflare Queues (step 12).
 *
 * Limits: 500 data rows and 100 KB of CSV text per import. Rows are sent in
 * batches of 50 as queue messages wrapped in the step 7 tenant envelope.
 * The consumer is idempotent: each row maps to a deterministic order ID that
 * contains the full import ID, and each row has a ledger entry keyed by
 * (org_id, import_id, row_number).
 */

export const IMPORT_MAX_ROWS = 500;
export const IMPORT_MAX_BYTES = 100 * 1024;
export const IMPORT_BATCH_SIZE = 50;
// Must stay in sync with queues.consumers[0].max_retries in wrangler.jsonc.
export const IMPORT_MAX_RETRIES = 3;
export const IMPORT_ALLOWED_ROLES = ["admin", "member"] as const;
export const IMPORT_CSV_HEADER = ["customer_id", "order_date", "product_id", "quantity"] as const;

export const CSV_TOO_MANY_ROWS_ERROR = `CSV has too many rows: maximum is ${IMPORT_MAX_ROWS} data rows.`;
export const CSV_TOO_LARGE_ERROR = `CSV is too large: maximum is 100 KB (${IMPORT_MAX_BYTES} bytes).`;
export const CSV_BAD_HEADER_ERROR =
  "Invalid CSV header. Expected exactly: customer_id,order_date,product_id,quantity";
export const CSV_ROW_COLUMNS_ERROR =
  "Each row must have exactly 4 columns: customer_id,order_date,product_id,quantity";
export const NOT_FOUND_ROW_ERROR = "Customer or product not found. Check the id and try again.";
export const FINAL_ATTEMPT_ROW_ERROR =
  "Temporary processing error after retries; order was not imported.";

const ImportMessageRowSchema = z.object({
  rowNumber: z.number().int().min(2).max(100000),
  customerId: z.string().max(100000),
  orderDate: z.string().max(100000),
  productId: z.string().max(100000),
  quantity: z.string().max(100000),
  rowError: z.string().max(1000).optional(),
});

export const ImportMessageSchema = z.object({
  orgId: z.string().min(1).max(500),
  userId: z.string().min(1).max(500),
  requestId: z.string().min(1).max(500),
  importId: z.string().min(1).max(500),
  batchIndex: z.number().int().min(0).max(100000),
  rows: z.array(ImportMessageRowSchema).min(1).max(IMPORT_BATCH_SIZE),
});

export type ImportMessageRow = z.infer<typeof ImportMessageRowSchema>;
export type OrderImportMessage = z.infer<typeof ImportMessageSchema>;

export interface ParsedImportRow extends ImportMessageRow {}

export type ParseImportCsvResult =
  | { ok: true; rows: ParsedImportRow[] }
  | { ok: false; error: string };

interface CsvRecord {
  fields: string[];
}

function splitCsvRecords(text: string): { ok: true; records: string[][] } | { ok: false; error: string } {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      continue;
    }

    if (ch === ",") {
      record.push(field);
      field = "";
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
      continue;
    }

    field += ch;
  }

  if (inQuotes) {
    return { ok: false, error: "Invalid CSV: unterminated quoted field." };
  }

  if (field.length > 0 || record.length > 0) {
    record.push(field);
    records.push(record);
  }

  return {
    ok: true,
    records: records.filter((r) => r.some((f) => f.trim() !== "")),
  };
}

/**
 * Parse and validate the CSV header and limits. Row-level data problems are
 * carried in the parsed rows (as rowError or empty/invalid fields) so the
 * consumer can record them as failed rows instead of rejecting the import.
 */
export function parseImportCsv(csvText: string): ParseImportCsvResult {
  if (typeof csvText !== "string") {
    return { ok: false, error: "csv must be a string containing CSV text." };
  }

  const byteLength = new TextEncoder().encode(csvText).length;
  if (byteLength > IMPORT_MAX_BYTES) {
    return { ok: false, error: `${CSV_TOO_LARGE_ERROR} Got ${byteLength} bytes.` };
  }

  const withoutBom = csvText.replace(/^\uFEFF/, "");
  const split = splitCsvRecords(withoutBom);
  if (!split.ok) return split;

  const records: CsvRecord[] = split.records.map((fields) => ({ fields }));
  if (records.length === 0) {
    return { ok: false, error: CSV_BAD_HEADER_ERROR };
  }

  const header = records[0].fields.map((f) => f.trim());
  if (
    header.length !== IMPORT_CSV_HEADER.length ||
    header.some((name, i) => name !== IMPORT_CSV_HEADER[i])
  ) {
    return { ok: false, error: CSV_BAD_HEADER_ERROR };
  }

  const dataRecords = records.slice(1);
  if (dataRecords.length === 0) {
    return { ok: false, error: "CSV has no data rows." };
  }
  if (dataRecords.length > IMPORT_MAX_ROWS) {
    return { ok: false, error: `${CSV_TOO_MANY_ROWS_ERROR} Got ${dataRecords.length}.` };
  }

  const rows: ParsedImportRow[] = dataRecords.map((rec, index) => {
    const rowNumber = index + 2;
    const cols = rec.fields;
    const row: ParsedImportRow = {
      rowNumber,
      customerId: (cols[0] ?? "").trim(),
      orderDate: (cols[1] ?? "").trim(),
      productId: (cols[2] ?? "").trim(),
      quantity: (cols[3] ?? "").trim(),
    };
    if (cols.length !== 4) {
      row.rowError = CSV_ROW_COLUMNS_ERROR;
    }
    return row;
  });

  return { ok: true, rows };
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export function orderIdForImportRow(importId: string, rowNumber: number): string {
  // Full import ID is part of the order ID, making the insert idempotent per
  // (import, row) and collision-safe across imports.
  return `IMP-${importId}-${rowNumber}`;
}

export interface OrderImportEnv {
  DB: any;
  HYPERDRIVE: { connectionString: string };
  HYPERDRIVE_ENTERPRISE: { connectionString: string };
  ORDER_IMPORTS?: Queue<OrderImportMessage>;
  [key: string]: any;
}

export type RunInTenant = (
  ctx: TenantContext,
  fn: (client: Client) => Promise<any>
) => Promise<any>;

export interface ImportToolOptions {
  runInTenant?: RunInTenant;
}

function makeTenantRunner(router: TenantRouter, options: ImportToolOptions): RunInTenant {
  return (
    options.runInTenant ??
    ((ctx, fn) => forTenantWithRouter(router, ctx, fn))
  );
}

function withRequestId(ctx: TenantContext): TenantContext {
  return { ...ctx, requestId: ctx.requestId || newRequestId() };
}

export interface BulkImportToolResult {
  [key: string]: unknown;
  content: [{ type: "text"; text: string }];
  isError?: boolean;
  structuredContent?: {
    importId: string;
    totalRows: number;
    batchesQueued: number;
    status: "queued";
  };
}

function logPgErrorCode(context: string, err: unknown): void {
  const code =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code ?? "unknown")
      : "non-pg";
  console.error(`[order-imports] ${context} error code=${code}`);
}

async function insertImportRows(
  client: Client,
  orgId: string,
  importId: string,
  rows: ParsedImportRow[]
): Promise<void> {
  for (const part of chunk(rows, 50)) {
    const params: unknown[] = [];
    const values = part.map((row) => {
      const base = params.length;
      params.push(
        orgId,
        importId,
        row.rowNumber,
        row.customerId,
        row.orderDate,
        row.productId,
        row.quantity
      );
      return `($${base + 1},$${base + 2},$${base + 3},'pending',$${base + 4},$${base + 5},$${base + 6},$${base + 7})`;
    });
    await client.query(
      `INSERT INTO public.order_import_rows
        (org_id, import_id, row_number, status, customer_id, order_date, product_id, quantity)
       VALUES ${values.join(", ")}`,
      params
    );
  }
}

async function markImportEnqueueFailed(
  runInTenant: RunInTenant,
  ctx: TenantContext,
  importId: string
): Promise<void> {
  const reason = "Import could not be queued; no orders were imported.";
  await runInTenant(ctx, async (client) => {
    await client.query(
      `UPDATE public.order_imports
       SET status = 'failed', refusal_reason = $3, updated_at = now()
       WHERE org_id = $1 AND import_id = $2`,
      [ctx.orgId, importId, reason]
    );
    await client.query(
      `UPDATE public.order_import_rows
       SET status = 'failed', error = $3, updated_at = now()
       WHERE org_id = $1 AND import_id = $2 AND status = 'pending'`,
      [ctx.orgId, importId, reason]
    );
  });
}

/**
 * bulk_import_orders: validate CSV, record the import and pending rows in
 * Neon, enqueue batches of 50 rows wrapped in the step 7 tenant envelope,
 * and return the import ID immediately.
 */
export async function runBulkImportOrders(
  env: OrderImportEnv,
  tenantCtx: TenantContext,
  router: TenantRouter,
  csvText: string,
  options: ImportToolOptions = {}
): Promise<BulkImportToolResult> {
  const parsed = parseImportCsv(csvText);
  if (!parsed.ok) {
    return { content: [{ type: "text", text: parsed.error }], isError: true };
  }

  const ctx = withRequestId(tenantCtx);
  const runInTenant = makeTenantRunner(router, options);
  const importId = crypto.randomUUID();
  const totalRows = parsed.rows.length;

  try {
    await runInTenant(ctx, async (client) => {
      await client.query(
        `INSERT INTO public.order_imports
          (org_id, import_id, created_by, status, total_rows)
         VALUES ($1, $2, $3, 'queued', $4)`,
        [ctx.orgId, importId, ctx.userId, totalRows]
      );
      await insertImportRows(client, ctx.orgId, importId, parsed.rows);
    });
  } catch (err) {
    logPgErrorCode("record import", err);
    return {
      content: [{ type: "text", text: "Could not start the import, please try again." }],
      isError: true,
    };
  }

  const batches = chunk(parsed.rows, IMPORT_BATCH_SIZE);
  const messages: OrderImportMessage[] = batches.map((rows, batchIndex) => ({
    orgId: ctx.orgId,
    userId: ctx.userId,
    requestId: ctx.requestId,
    importId,
    batchIndex,
    rows,
  }));

  if (!env.ORDER_IMPORTS) {
    logPgErrorCode("enqueue import", { code: "QUEUE_BINDING_MISSING" });
    try {
      await markImportEnqueueFailed(runInTenant, ctx, importId);
    } catch (err) {
      logPgErrorCode("mark enqueue failure", err);
    }
    return {
      content: [{ type: "text", text: `Could not queue import ${importId}: queue binding is not configured.` }],
      isError: true,
    };
  }

  try {
    await env.ORDER_IMPORTS.sendBatch(messages.map((body) => ({ body })));
  } catch (err) {
    logPgErrorCode("enqueue import", err);
    try {
      await markImportEnqueueFailed(runInTenant, ctx, importId);
    } catch (markErr) {
      logPgErrorCode("mark enqueue failure", markErr);
    }
    return {
      content: [{ type: "text", text: `Could not queue import ${importId}. Please try again.` }],
      isError: true,
    };
  }

  return {
    content: [
      {
        type: "text",
        text:
          `Import ${importId} queued with ${totalRows} row(s) in ${messages.length} batch(es). ` +
          `Use get_import_status with importId "${importId}" to check progress.`,
      },
    ],
    structuredContent: {
      importId,
      totalRows,
      batchesQueued: messages.length,
      status: "queued",
    },
  };
}

export interface ImportStatusFailedRow {
  rowNumber: number;
  reason: string;
}

export type ImportDisplayStatus =
  | "queued"
  | "processing"
  | "complete"
  | "partial"
  | "refused"
  | "failed";

/**
 * Derive the status shown by get_import_status from the stored import status
 * and the row-table counts. A queued import that has no pending rows left is
 * complete (no failed rows) or partial (some failed rows); one that still has
 * pending rows is queued until any row has been processed, then processing.
 * Refused and failed imports keep their stored status.
 */
export function deriveImportStatus(
  storedStatus: string,
  rowsDone: number,
  rowsFailed: number,
  rowsPending: number
): { status: ImportDisplayStatus; finished: boolean } {
  const finished = storedStatus === "refused" || rowsPending === 0;
  if (storedStatus === "refused") return { status: "refused", finished };
  if (storedStatus === "failed") return { status: "failed", finished };
  if (finished) {
    return { status: rowsFailed > 0 ? "partial" : "complete", finished };
  }
  const started = rowsDone > 0 || rowsFailed > 0;
  return { status: started ? "processing" : "queued", finished };
}

export interface ImportStatusReport {
  importId: string;
  status: ImportDisplayStatus;
  totalRows: number;
  rowsDone: number;
  rowsFailed: number;
  rowsPending: number;
  finished: boolean;
  reason: string | null;
  failedRows: ImportStatusFailedRow[];
  failedRowsTruncated: boolean;
}

export type GetImportStatusResult =
  | { found: true; report: ImportStatusReport }
  | { found: false; error: string };

/**
 * get_import_status: read the import and compute done/failed/pending counts
 * from the row table (never from counters), scoped to the signed-in user's
 * imports in their company.
 */
export async function runGetImportStatus(
  env: OrderImportEnv,
  tenantCtx: TenantContext,
  router: TenantRouter,
  importId: string,
  options: ImportToolOptions = {}
): Promise<GetImportStatusResult> {
  const ctx = withRequestId(tenantCtx);
  const runInTenant = makeTenantRunner(router, options);

  try {
    return await runInTenant(ctx, async (client) => {
      const imp = await client.query(
        `SELECT import_id, created_by, status, total_rows, refusal_reason
         FROM public.order_imports
         WHERE org_id = $1 AND import_id = $2 AND created_by = $3`,
        [ctx.orgId, importId, ctx.userId]
      );
      if (imp.rows.length === 0) {
        return { found: false as const, error: "Import not found." };
      }

      const counts = await client.query(
        `SELECT
           (count(*))::int AS total,
           (count(*) FILTER (WHERE status = 'done'))::int AS done,
           (count(*) FILTER (WHERE status = 'failed'))::int AS failed,
           (count(*) FILTER (WHERE status = 'pending'))::int AS pending
         FROM public.order_import_rows
         WHERE org_id = $1 AND import_id = $2`,
        [ctx.orgId, importId]
      );
      const failedRows = await client.query(
        `SELECT row_number, error
         FROM public.order_import_rows
         WHERE org_id = $1 AND import_id = $2 AND status = 'failed'
         ORDER BY row_number
         LIMIT 20`,
        [ctx.orgId, importId]
      );

      const row = imp.rows[0] as {
        status: string;
        total_rows: number;
        refusal_reason: string | null;
      };
      const countRow = (counts.rows[0] ?? {}) as {
        total?: number | string;
        done?: number | string;
        failed?: number | string;
        pending?: number | string;
      };
      const totalRows = Number(countRow.total ?? 0);
      const rowsDone = Number(countRow.done ?? 0);
      const rowsFailed = Number(countRow.failed ?? 0);
      const rowsPending = Number(countRow.pending ?? 0);
      const failedList: ImportStatusFailedRow[] = failedRows.rows.map((r: any) => ({
        rowNumber: Number(r.row_number),
        reason: r.error || "Unknown error",
      }));
      const { status, finished } = deriveImportStatus(
        row.status,
        rowsDone,
        rowsFailed,
        rowsPending
      );

      const report: ImportStatusReport = {
        importId,
        status,
        totalRows,
        rowsDone,
        rowsFailed,
        rowsPending,
        finished,
        reason: row.refusal_reason ?? null,
        failedRows: failedList,
        failedRowsTruncated: rowsFailed > failedList.length,
      };
      return { found: true as const, report };
    });
  } catch (err) {
    logPgErrorCode("get import status", err);
    return { found: false, error: "Could not read import status, please try again." };
  }
}

export function formatImportStatusText(report: ImportStatusReport): string {
  const lines: string[] = [];
  lines.push(
    `Import ${report.importId}: ${report.finished ? "finished" : "in progress"} (status: ${report.status}).`
  );
  lines.push(
    `Rows: ${report.totalRows} total, ${report.rowsDone} done, ${report.rowsFailed} failed, ${report.rowsPending} pending.`
  );
  if (report.reason) {
    lines.push(`Reason: ${report.reason}`);
  }
  if (report.failedRows.length === 0) {
    if (report.rowsFailed > 0) {
      lines.push(`Failed rows: ${report.rowsFailed} (details not available).`);
    } else {
      lines.push("No failed rows.");
    }
  } else {
    lines.push(`Failed rows (showing ${report.failedRows.length} of ${report.rowsFailed}):`);
    for (const row of report.failedRows) {
      lines.push(`- Row ${row.rowNumber}: ${row.reason}`);
    }
    if (report.failedRowsTruncated) {
      lines.push(
        `... and ${report.rowsFailed - report.failedRows.length} more failed row(s) not shown.`
      );
    }
  }
  return lines.join("\n");
}

class RowBusinessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RowBusinessError";
  }
}

function validateImportRowFields(row: ImportMessageRow): string | null {
  if (row.customerId === "") return "customer_id is required.";
  if (!/^\d+$/.test(row.customerId) || !/^[1-9]\d*$/.test(row.customerId)) {
    return "customer_id must be a positive integer.";
  }
  if (row.orderDate === "") return "order_date is required.";
  if (!isValidIsoDate(row.orderDate)) {
    return "order_date must be a valid date in YYYY-MM-DD format.";
  }
  if (row.productId === "") return "product_id is required.";
  if (!/^[1-9]\d*$/.test(row.productId)) {
    return "product_id must be a positive integer.";
  }
  if (row.quantity === "") return "quantity is required.";
  if (!/^\d+$/.test(row.quantity)) {
    return "quantity must be an integer between 1 and 1000.";
  }
  const quantity = Number(row.quantity);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000) {
    return "quantity must be an integer between 1 and 1000.";
  }
  return null;
}

function isValidIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

async function markRowFailed(
  client: Client,
  orgId: string,
  importId: string,
  rowNumber: number,
  reason: string
): Promise<void> {
  await client.query(
    `UPDATE public.order_import_rows
     SET status = 'failed', error = $4, updated_at = now()
     WHERE org_id = $1 AND import_id = $2 AND row_number = $3 AND status = 'pending'`,
    [orgId, importId, rowNumber, reason]
  );
}

async function processImportRow(
  client: Client,
  orgId: string,
  importId: string,
  row: ImportMessageRow
): Promise<void> {
  const existing = await client.query(
    `SELECT status, order_id
     FROM public.order_import_rows
     WHERE org_id = $1 AND import_id = $2 AND row_number = $3
     FOR UPDATE`,
    [orgId, importId, row.rowNumber]
  );
  if (existing.rows.length === 0) {
    // Not part of this import's row ledger; never write an order for it.
    return;
  }
  const priorStatus = String(existing.rows[0].status);
  if (priorStatus === "done" || priorStatus === "failed") {
    // Already handled by an earlier delivery or batch: duplicate delivery is a no-op.
    return;
  }

  if (row.rowError) {
    await markRowFailed(client, orgId, importId, row.rowNumber, row.rowError);
    return;
  }

  const validationError = validateImportRowFields(row);
  if (validationError) {
    await markRowFailed(client, orgId, importId, row.rowNumber, validationError);
    return;
  }

  const customerId = row.customerId;
  const productId = row.productId;
  const orderDate = row.orderDate;
  const quantity = Number(row.quantity);
  const orderId = orderIdForImportRow(importId, row.rowNumber);

  let savepointOpen = false;
  try {
    await client.query("SAVEPOINT import_row");
    savepointOpen = true;

    const customer = await client.query(
      "SELECT customer_id FROM public.customers WHERE org_id = $1 AND customer_id = $2",
      [orgId, customerId]
    );
    if (customer.rows.length === 0) {
      throw new RowBusinessError(NOT_FOUND_ROW_ERROR);
    }

    const product = await client.query(
      "SELECT product_id, list_price FROM public.products WHERE org_id = $1 AND product_id = $2",
      [orgId, productId]
    );
    if (product.rows.length === 0) {
      throw new RowBusinessError(NOT_FOUND_ROW_ERROR);
    }
    const unitPrice = product.rows[0].list_price;

    const insertedOrder = await client.query(
      `INSERT INTO public.orders (org_id, order_id, order_date, customer_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (org_id, order_id) DO NOTHING
       RETURNING order_id`,
      [orgId, orderId, orderDate, customerId]
    );

    if (insertedOrder.rows.length > 0) {
      await client.query(
        `INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
         VALUES ($1, $2, $3, $4, $5)`,
        [orgId, orderId, productId, quantity, unitPrice]
      );
    } else {
      // The deterministic order ID already exists. Only mark the row done if
      // that order (and line item) is already recorded for this row.
      const recorded = await client.query(
        `SELECT 1
         FROM public.orders o
         JOIN public.order_items oi
           ON oi.org_id = o.org_id AND oi.order_id = o.order_id
         WHERE o.org_id = $1
           AND o.order_id = $2
           AND o.customer_id = $3
           AND o.order_date = $4::date
           AND oi.product_id = $5
           AND oi.quantity = $6
         LIMIT 1`,
        [orgId, orderId, customerId, orderDate, productId, quantity]
      );
      if (recorded.rows.length === 0) {
        throw new RowBusinessError("Order ID already exists for a different order.");
      }
    }

    const updated = await client.query(
      `UPDATE public.order_import_rows
       SET status = 'done', order_id = $4, error = NULL, updated_at = now()
       WHERE org_id = $1 AND import_id = $2 AND row_number = $3 AND status = 'pending'`,
      [orgId, importId, row.rowNumber, orderId]
    );
    if (updated.rowCount !== 1) {
      throw new Error("Could not record imported row");
    }

    await client.query("RELEASE SAVEPOINT import_row");
    savepointOpen = false;
  } catch (err) {
    if (savepointOpen) {
      try {
        await client.query("ROLLBACK TO SAVEPOINT import_row");
        await client.query("RELEASE SAVEPOINT import_row");
      } catch (rollbackErr) {
        // If the savepoint cannot be rolled back, rethrow the original error
        // so the whole message transaction is rolled back.
        logPgErrorCode("savepoint rollback", rollbackErr);
      }
    }

    if (err instanceof RowBusinessError) {
      await markRowFailed(client, orgId, importId, row.rowNumber, err.message);
      return;
    }

    // Any other error (including temporary database errors) must roll back
    // the whole message so the queue retries the message.
    throw err;
  }
}

export interface ImportConsumerOptions {
  maxRetries?: number;
  checkMembership?: (
    env: OrderImportEnv,
    orgId: string,
    userId: string
  ) => Promise<{ role: string } | null>;
  getTier?: (env: OrderImportEnv, orgId: string) => Promise<Tier>;
  runInTenant?: (
    env: OrderImportEnv,
    ctx: TenantContext,
    fn: (client: Client) => Promise<any>
  ) => Promise<any>;
}

async function defaultCheckMembership(
  env: OrderImportEnv,
  orgId: string,
  userId: string
): Promise<{ role: string } | null> {
  const db = drizzle(env.DB as any);
  const rows = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, orgId), eq(member.userId, userId)))
    .limit(1);
  return rows[0] ?? null;
}

function consumerRunInTenant(
  env: OrderImportEnv,
  options: ImportConsumerOptions
): (ctx: TenantContext, fn: (client: Client) => Promise<any>) => Promise<any> {
  if (options.runInTenant) {
    return (ctx, fn) => options.runInTenant!(env, ctx, fn);
  }
  return (ctx, fn) => forTenantWithRouter(new TenantRouter(env), ctx, fn);
}

async function refuseImport(
  env: OrderImportEnv,
  options: ImportConsumerOptions,
  message: OrderImportMessage,
  tier: Tier,
  reason: string
): Promise<void> {
  const runInTenant = consumerRunInTenant(env, options);
  const ctx: TenantContext = {
    orgId: message.orgId,
    userId: message.userId,
    role: "member",
    tier,
    requestId: message.requestId,
  };

  await runInTenant(ctx, async (client) => {
    const imp = await client.query(
      `SELECT created_by
       FROM public.order_imports
       WHERE org_id = $1 AND import_id = $2
       FOR UPDATE`,
      [message.orgId, message.importId]
    );
    if (imp.rows.length === 0) return;
    if (String(imp.rows[0].created_by) !== message.userId) return;

    await client.query(
      `UPDATE public.order_imports
       SET status = 'refused', refusal_reason = $4, updated_at = now()
       WHERE org_id = $1 AND import_id = $2 AND created_by = $3`,
      [message.orgId, message.importId, message.userId, reason]
    );
    await client.query(
      `UPDATE public.order_import_rows
       SET status = 'failed', error = $3, updated_at = now()
       WHERE org_id = $1 AND import_id = $2 AND status = 'pending'`,
      [message.orgId, message.importId, reason]
    );
  });
}

/**
 * Process one queue message: validate tenant membership and role, load the
 * import in a tenant-scoped transaction (RLS applies), and process each row
 * idempotently. Throws only for temporary/infrastructure errors so the caller
 * retries; expected row failures are recorded and the message resolves.
 */
export async function processImportMessage(
  env: OrderImportEnv,
  message: OrderImportMessage,
  options: ImportConsumerOptions = {}
): Promise<void> {
  const checkMembership = options.checkMembership ?? defaultCheckMembership;
  const getTier = options.getTier ?? ((e, orgId) => TenantRouter.getTier(e, orgId));

  const membership = await checkMembership(env, message.orgId, message.userId);
  const tier = await getTier(env, message.orgId);

  if (
    !membership ||
    !(IMPORT_ALLOWED_ROLES as readonly string[]).includes(membership.role)
  ) {
    const reason = !membership
      ? "User is no longer a member of this company."
      : `Role "${membership.role}" is not allowed to import orders (allowed roles: admin, member).`;
    await refuseImport(env, options, message, tier, reason);
    return;
  }

  const ctx: TenantContext = {
    orgId: message.orgId,
    userId: message.userId,
    role: membership.role,
    tier,
    requestId: message.requestId,
  };
  const runInTenant = consumerRunInTenant(env, options);

  await runInTenant(ctx, async (client) => {
    const imp = await client.query(
      `SELECT status, created_by
       FROM public.order_imports
       WHERE org_id = $1 AND import_id = $2
       FOR UPDATE`,
      [message.orgId, message.importId]
    );
    if (imp.rows.length === 0) return;
    if (String(imp.rows[0].created_by) !== message.userId) return;
    if (String(imp.rows[0].status) === "refused") return;

    for (const row of message.rows) {
      await processImportRow(client, message.orgId, message.importId, row);
    }

    await client.query(
      `UPDATE public.order_imports
       SET updated_at = now()
       WHERE org_id = $1 AND import_id = $2`,
      [message.orgId, message.importId]
    );
  });
}

async function finalizeFailedMessageRows(
  env: OrderImportEnv,
  options: ImportConsumerOptions,
  message: OrderImportMessage,
  reason: string
): Promise<void> {
  const getTier = options.getTier ?? ((e, orgId) => TenantRouter.getTier(e, orgId));
  const tier = await getTier(env, message.orgId);
  const runInTenant = consumerRunInTenant(env, options);
  const rowNumbers = message.rows.map((r) => r.rowNumber);
  const ctx: TenantContext = {
    orgId: message.orgId,
    userId: message.userId,
    role: "member",
    tier,
    requestId: message.requestId,
  };

  await runInTenant(ctx, async (client) => {
    await client.query(
      `UPDATE public.order_import_rows
       SET status = 'failed', error = $4, updated_at = now()
       WHERE org_id = $1 AND import_id = $2 AND status = 'pending'
         AND row_number = ANY($3::int[])`,
      [message.orgId, message.importId, rowNumbers, reason]
    );
    await client.query(
      `UPDATE public.order_imports
       SET status = CASE WHEN status = 'refused' THEN status ELSE 'failed' END,
           refusal_reason = CASE WHEN status = 'refused' THEN refusal_reason ELSE COALESCE(refusal_reason, $3) END,
           updated_at = now()
       WHERE org_id = $1 AND import_id = $2`,
      [message.orgId, message.importId, reason]
    );
  });
}

export interface QueueMessageLike {
  body: unknown;
  attempts: number;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export interface MessageBatchLike {
  messages: readonly QueueMessageLike[];
}

/**
 * Queue consumer handler for order-imports. One message per batch
 * (max_batch_size: 1). Transient failures retry the message; on the last
 * delivery attempt, unfinished rows are recorded as failed and the message is
 * still retried so it reaches the dead-letter queue.
 */
export async function handleOrderImportQueueBatch(
  batch: MessageBatchLike,
  env: OrderImportEnv,
  options: ImportConsumerOptions = {}
): Promise<void> {
  const maxRetries = options.maxRetries ?? IMPORT_MAX_RETRIES;

  for (const msg of batch.messages) {
    const parsed = ImportMessageSchema.safeParse(msg.body);
    if (!parsed.success) {
      // Malformed messages cannot be tied to an import; log only sanitized
      // information and drop them instead of poisoning the queue forever.
      console.error("[order-imports] invalid message shape; acknowledging without processing");
      msg.ack();
      continue;
    }

    const message = parsed.data;
    try {
      await processImportMessage(env, message, options);
      msg.ack();
    } catch (err) {
      logPgErrorCode("queue message", err);
      const isLastAttempt = msg.attempts >= maxRetries + 1;
      if (isLastAttempt) {
        try {
          await finalizeFailedMessageRows(env, options, message, FINAL_ATTEMPT_ROW_ERROR);
        } catch (finalizeErr) {
          logPgErrorCode("finalize failed rows", finalizeErr);
        }
      }
      // Retry explicitly; on the last attempt this routes the message to the
      // dead-letter queue after the rows were marked failed.
      msg.retry();
    }
  }
}
