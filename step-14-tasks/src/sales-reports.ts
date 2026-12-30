import type { WorkflowStepConfig } from "cloudflare:workers";
import type { Client } from "pg";
import { newRequestId, type TenantContext } from "./tenant";
import { forTenantWithRouter, type TenantRouter } from "./tenant-router";

/**
 * Step 13 durable sales reports: shared types, pure aggregation helpers, and
 * the three MCP tools that start, inspect and approve a report Workflow.
 */

export const SALES_REPORT_APPROVAL_EVENT = "report-approval";
export const SALES_REPORT_APPROVAL_TIMEOUT = "7 days";
export const SALES_REPORT_CONFIRMATION_EVENT = "report-confirmation";
export const SALES_REPORT_CONFIRMATION_TIMEOUT = "1 hour";
export const SALES_REPORT_CONFIRMATION_INPUT_KEY = "confirm_long_report";
export const SALES_REPORT_PAGE_SIZE = 500;
export const SALES_REPORT_MAX_PAGES = 400;
export const SALES_REPORT_MAX_MONTHS = 60;
// Long enough to outlive the 1-hour confirmation wait and the 7-day approval wait.
export const SALES_REPORT_TASK_TTL_MS = 8 * 24 * 60 * 60 * 1000;
export const SALES_REPORT_TASK_POLL_INTERVAL_MS = 1000;

export const SALES_REPORT_STEP_CONFIG: WorkflowStepConfig = {
  retries: {
    limit: 5,
    delay: "5 seconds",
    backoff: "exponential",
  },
  timeout: "2 minutes",
};

export type ReportStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "approved"
  | "published"
  | "refused"
  | "expired"
  | "failed";

export interface SalesReportParams {
  orgId: string;
  userId: string;
  requestId: string;
  reportId: string;
  year: number;
  months?: number;
}

export interface SalesReportRange {
  year: number;
  months: number;
  startDate: string;
  endDate: string;
  endExclusive: string;
  startYear: number;
  startMonth: number;
}

/**
 * `year` is the ending calendar year and `months` is the number of calendar
 * months ending on December 31 of that year. For example, year=2024 and
 * months=18 cover 2023-07-01 through 2024-12-31 inclusive.
 */
export function resolveSalesReportRange(
  year: number,
  months: number = 12
): SalesReportRange {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new Error("year must be an integer between 2000 and 2100.");
  }
  if (!Number.isInteger(months) || months < 1 || months > SALES_REPORT_MAX_MONTHS) {
    throw new Error(`months must be an integer between 1 and ${SALES_REPORT_MAX_MONTHS}.`);
  }
  const endMonthIndex = year * 12 + 11;
  const startMonthIndex = endMonthIndex - (months - 1);
  const startYear = Math.floor(startMonthIndex / 12);
  const startMonth = (startMonthIndex % 12) + 1;
  const pad = (value: number) => String(value).padStart(2, "0");
  return {
    year,
    months,
    startDate: `${startYear}-${pad(startMonth)}-01`,
    endDate: `${year}-12-31`,
    endExclusive: `${year + 1}-01-01`,
    startYear,
    startMonth,
  };
}

export interface ConfirmationEventPayload {
  orgId: string;
  reportId: string;
  userId: string;
  confirmed: boolean;
  answerUserId?: string;
  inputResponses?: Record<string, { action: string; content?: { confirm?: boolean } }>;
}

export interface ApprovalEventPayload {
  approverUserId: string;
  orgId: string;
  reportId: string;
}

export interface SalesReportEnv {
  DB: any;
  HYPERDRIVE: { connectionString: string };
  HYPERDRIVE_ENTERPRISE: { connectionString: string };
  REPORTS_WORKFLOW?: Workflow<SalesReportParams>;
  [key: string]: any;
}

export type RunInTenant = (
  ctx: TenantContext,
  fn: (client: Client) => Promise<any>
) => Promise<any>;

export interface SalesReportToolOptions {
  runInTenant?: RunInTenant;
}

function makeTenantRunner(
  router: TenantRouter,
  options: SalesReportToolOptions
): RunInTenant {
  return (
    options.runInTenant ??
    ((ctx, fn) => forTenantWithRouter(router, ctx, fn))
  );
}

function withRequestId(ctx: TenantContext): TenantContext {
  return { ...ctx, requestId: ctx.requestId || newRequestId() };
}

function logPgErrorCode(context: string, err: unknown): void {
  const code =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code ?? "unknown")
      : "error";
  console.error(`[sales-reports] ${context} code=${code}`);
}

export interface TotalsBucket {
  revenueCents: number;
  units: number;
}

export interface ProductBucket extends TotalsBucket {
  productId: string;
  name: string;
}

export interface CustomerBucket extends TotalsBucket {
  customerId: string;
  name: string;
}

export interface PagePartialTotals {
  months: Record<string, TotalsBucket>;
  products: Record<string, ProductBucket>;
  customers: Record<string, CustomerBucket>;
}

export interface OrderLineRow {
  order_date: string;
  order_id: string;
  customer_id: string | number;
  customer_name: string;
  product_id: string | number;
  product_name: string;
  quantity: number | string;
  line_total: string | number;
}

export interface OrderCursor {
  orderDate: string;
  orderId: string;
  productId: string;
}

export interface MonthlyTotal {
  month: string;
  revenueCents: number;
  units: number;
}

export interface MonthlyTotals {
  monthly: MonthlyTotal[];
  totalRevenueCents: number;
  totalUnits: number;
}

export interface ProductTotal extends ProductBucket {}
export interface CustomerTotal extends CustomerBucket {}

export interface SalesReportSummary {
  reportId: string;
  year: number;
  months?: number;
  startDate?: string;
  endDate?: string;
  currency: "USD";
  totalRevenue: number;
  totalUnits: number;
  monthly: Array<{ month: string; revenue: number; units: number }>;
  products: Array<{
    productId: string;
    name: string;
    revenue: number;
    units: number;
  }>;
  customers: Array<{
    customerId: string;
    name: string;
    revenue: number;
    units: number;
  }>;
}

export function moneyToCents(value: string | number): number {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new Error("Invalid money value.");
  }
  const raw = typeof value === "number" ? value.toFixed(2) : String(value).trim();
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(raw);
  if (!match) {
    throw new Error("Invalid money value.");
  }
  const whole = Number(match[2]);
  const fraction = (match[3] ?? "").padEnd(2, "0");
  let cents = whole * 100 + Number(fraction.slice(0, 2));
  if (fraction.length > 2 && Number(fraction[2]) >= 5) cents += 1;
  return match[1] ? -cents : cents;
}

function centsToDollars(cents: number): number {
  return Math.round(cents) / 100;
}

function addTotals(
  map: Record<string, TotalsBucket>,
  key: string,
  revenueCents: number,
  units: number
): void {
  const bucket = map[key];
  if (bucket) {
    bucket.revenueCents += revenueCents;
    bucket.units += units;
  } else {
    map[key] = { revenueCents, units };
  }
}

export function aggregateOrderLines(rows: OrderLineRow[]): PagePartialTotals {
  const partial: PagePartialTotals = { months: {}, products: {}, customers: {} };
  for (const row of rows) {
    const cents = moneyToCents(row.line_total);
    const units = Number(row.quantity);
    const month = String(row.order_date).slice(0, 7);
    addTotals(partial.months, month, cents, units);

    const productId = String(row.product_id);
    const product = partial.products[productId];
    if (product) {
      product.revenueCents += cents;
      product.units += units;
      product.name = row.product_name;
    } else {
      partial.products[productId] = {
        productId,
        name: row.product_name,
        revenueCents: cents,
        units,
      };
    }

    const customerId = String(row.customer_id);
    const customer = partial.customers[customerId];
    if (customer) {
      customer.revenueCents += cents;
      customer.units += units;
      customer.name = row.customer_name;
    } else {
      partial.customers[customerId] = {
        customerId,
        name: row.customer_name,
        revenueCents: cents,
        units,
      };
    }
  }
  return partial;
}

export function mergeMonthlyTotals(
  partials: PagePartialTotals[],
  year: number,
  months: number = 12
): MonthlyTotals {
  const merged: Record<string, TotalsBucket> = {};
  for (const partial of partials) {
    for (const [month, bucket] of Object.entries(partial.months)) {
      addTotals(merged, month, bucket.revenueCents, bucket.units);
    }
  }
  const range = resolveSalesReportRange(year, months);
  const monthly: MonthlyTotal[] = [];
  let totalRevenueCents = 0;
  let totalUnits = 0;
  const startIndex = range.startYear * 12 + (range.startMonth - 1);
  for (let i = 0; i < months; i++) {
    const index = startIndex + i;
    const y = Math.floor(index / 12);
    const m = (index % 12) + 1;
    const month = `${y}-${String(m).padStart(2, "0")}`;
    const bucket = merged[month] ?? { revenueCents: 0, units: 0 };
    monthly.push({ month, revenueCents: bucket.revenueCents, units: bucket.units });
    totalRevenueCents += bucket.revenueCents;
    totalUnits += bucket.units;
  }
  return { monthly, totalRevenueCents, totalUnits };
}

export function mergeProductTotals(partials: PagePartialTotals[]): ProductTotal[] {
  const merged: Record<string, ProductBucket> = {};
  for (const partial of partials) {
    for (const [id, bucket] of Object.entries(partial.products)) {
      const existing = merged[id];
      if (existing) {
        existing.revenueCents += bucket.revenueCents;
        existing.units += bucket.units;
        existing.name = bucket.name;
      } else {
        merged[id] = { ...bucket };
      }
    }
  }
  return Object.values(merged).sort(
    (a, b) =>
      b.revenueCents - a.revenueCents ||
      b.units - a.units ||
      a.productId.localeCompare(b.productId)
  );
}

export function mergeCustomerTotals(partials: PagePartialTotals[]): CustomerTotal[] {
  const merged: Record<string, CustomerBucket> = {};
  for (const partial of partials) {
    for (const [id, bucket] of Object.entries(partial.customers)) {
      const existing = merged[id];
      if (existing) {
        existing.revenueCents += bucket.revenueCents;
        existing.units += bucket.units;
        existing.name = bucket.name;
      } else {
        merged[id] = { ...bucket };
      }
    }
  }
  return Object.values(merged).sort(
    (a, b) =>
      b.revenueCents - a.revenueCents ||
      b.units - a.units ||
      a.customerId.localeCompare(b.customerId)
  );
}

export function buildSalesReportSummary(
  params: Pick<SalesReportParams, "reportId" | "year" | "months">,
  monthly: MonthlyTotals,
  products: ProductTotal[],
  customers: CustomerTotal[]
): SalesReportSummary {
  const months = params.months ?? 12;
  const range = resolveSalesReportRange(params.year, months);
  return {
    reportId: params.reportId,
    year: params.year,
    ...(months !== 12
      ? { months, startDate: range.startDate, endDate: range.endDate }
      : {}),
    currency: "USD",
    totalRevenue: centsToDollars(monthly.totalRevenueCents),
    totalUnits: monthly.totalUnits,
    monthly: monthly.monthly.map((m) => ({
      month: m.month,
      revenue: centsToDollars(m.revenueCents),
      units: m.units,
    })),
    products: products.map((p) => ({
      productId: p.productId,
      name: p.name,
      revenue: centsToDollars(p.revenueCents),
      units: p.units,
    })),
    customers: customers.map((c) => ({
      customerId: c.customerId,
      name: c.name,
      revenue: centsToDollars(c.revenueCents),
      units: c.units,
    })),
  };
}

export function parseStoredSummary(value: unknown): SalesReportSummary | null {
  if (value == null) return null;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as SalesReportSummary;
    } catch {
      return null;
    }
  }
  if (typeof value === "object") return value as SalesReportSummary;
  return null;
}

export function shortReportSummary(summary: SalesReportSummary) {
  return {
    reportId: summary.reportId,
    year: summary.year,
    ...(summary.months !== undefined
      ? { months: summary.months, startDate: summary.startDate, endDate: summary.endDate }
      : {}),
    currency: summary.currency,
    totalRevenue: summary.totalRevenue,
    totalUnits: summary.totalUnits,
    monthly: summary.monthly,
    topProducts: summary.products.slice(0, 5),
    topCustomers: summary.customers.slice(0, 5),
    productCount: summary.products.length,
    customerCount: summary.customers.length,
  };
}

export interface StartSalesReportResult {
  [key: string]: unknown;
  content: [{ type: "text"; text: string }];
  isError?: boolean;
  structuredContent?: {
    runId: string;
    reportId: string;
    status: "queued";
    year: number;
    months?: number;
  };
}

export interface SalesReportRequest {
  year: number;
  months?: number;
}

export async function runStartSalesReport(
  env: SalesReportEnv,
  tenantCtx: TenantContext,
  router: TenantRouter,
  yearOrRequest: number | SalesReportRequest,
  options: SalesReportToolOptions = {}
): Promise<StartSalesReportResult> {
  const request =
    typeof yearOrRequest === "number" ? { year: yearOrRequest } : yearOrRequest;
  const year = request.year;
  const months = request.months ?? 12;
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    return {
      content: [{ type: "text", text: "year must be an integer between 2000 and 2100." }],
      isError: true,
    };
  }
  if (!Number.isInteger(months) || months < 1 || months > SALES_REPORT_MAX_MONTHS) {
    return {
      content: [
        {
          type: "text",
          text: `months must be an integer between 1 and ${SALES_REPORT_MAX_MONTHS}.`,
        },
      ],
      isError: true,
    };
  }
  if (months > 12) {
    return {
      content: [
        {
          type: "text",
          text: "Sales reports longer than 12 months require a Tasks-capable client with form elicitation confirmation (generate_sales_report). The fallback start_sales_report tool refuses long reports so confirmation cannot be skipped.",
        },
      ],
      isError: true,
    };
  }

  const ctx = withRequestId(tenantCtx);
  const runInTenant = makeTenantRunner(router, options);
  const reportId = crypto.randomUUID();

  try {
    await runInTenant(ctx, async (client) => {
      await client.query(
        `INSERT INTO public.reports
          (org_id, report_id, started_by, year, status, current_step)
         VALUES ($1, $2, $3, $4, 'queued', 'queued')`,
        [ctx.orgId, reportId, ctx.userId, year]
      );
    });
  } catch (err) {
    logPgErrorCode("start report record", err);
    return {
      content: [{ type: "text", text: "Could not start the report. Please try again." }],
      isError: true,
    };
  }

  if (!env.REPORTS_WORKFLOW) {
    logPgErrorCode("start report workflow", { code: "WORKFLOW_BINDING_MISSING" });
    try {
      await runInTenant(ctx, async (client) => {
        await client.query(
          `UPDATE public.reports
           SET status = 'failed', current_step = 'failed', error = $3, updated_at = now()
           WHERE org_id = $1 AND report_id = $2 AND status <> 'published'`,
          [ctx.orgId, reportId, "Report Workflow binding is not configured."]
        );
      });
    } catch (err) {
      logPgErrorCode("start report mark failed", err);
    }
    return {
      content: [{ type: "text", text: `Could not start report ${reportId}: Workflow binding is not configured.` }],
      isError: true,
    };
  }

  const params: SalesReportParams = {
    orgId: ctx.orgId,
    userId: ctx.userId,
    requestId: ctx.requestId,
    reportId,
    year,
    ...(months !== 12 ? { months } : {}),
  };

  try {
    await env.REPORTS_WORKFLOW.create({ id: reportId, params });
  } catch (err) {
    logPgErrorCode("start report workflow create", err);
    try {
      await runInTenant(ctx, async (client) => {
        await client.query(
          `UPDATE public.reports
           SET status = 'failed', current_step = 'failed', error = $3, updated_at = now()
           WHERE org_id = $1 AND report_id = $2 AND status <> 'published'`,
          [ctx.orgId, reportId, "Report Workflow could not be started."]
        );
      });
    } catch (markErr) {
      logPgErrorCode("start report mark failed", markErr);
    }
    return {
      content: [{ type: "text", text: `Could not start report ${reportId}. Please try again.` }],
      isError: true,
    };
  }

  const range = resolveSalesReportRange(year, months);
  const label =
    months === 12
      ? `${year}`
      : `${range.startDate} to ${range.endDate} (${months} months ending ${year})`;
  return {
    content: [
      {
        type: "text",
        text: `Report ${reportId} for ${label} started (run ID: ${reportId}). Use get_report_status with runId "${reportId}" to check progress.`,
      },
    ],
    structuredContent: {
      runId: reportId,
      reportId,
      status: "queued",
      year,
      ...(months !== 12 ? { months } : {}),
    },
  };
}

export interface ReportStatusView {
  runId: string;
  reportId: string;
  year: number;
  status: ReportStatus;
  currentStep: string | null;
  workflowStatus: string | null;
  error: string | null;
  reason: string | null;
  approvedBy: string | null;
  finished: boolean;
  summary: ReturnType<typeof shortReportSummary> | null;
}

export type GetReportStatusResult =
  | { found: true; report: ReportStatusView }
  | { found: false; error: string };

const FINISHED_REPORT_STATUSES = new Set<ReportStatus>([
  "published",
  "refused",
  "expired",
  "failed",
]);

export async function runGetReportStatus(
  env: SalesReportEnv,
  tenantCtx: TenantContext,
  router: TenantRouter,
  runId: string,
  options: SalesReportToolOptions = {}
): Promise<GetReportStatusResult> {
  const ctx = withRequestId(tenantCtx);
  const runInTenant = makeTenantRunner(router, options);

  try {
    const rowResult = await runInTenant(ctx, async (client) => {
      return await client.query(
        `SELECT report_id, started_by, year, status, current_step, summary,
                error, refusal_reason, approved_by, approved_at, published_at,
                created_at, updated_at
         FROM public.reports
         WHERE org_id = $1 AND report_id = $2`,
        [ctx.orgId, runId]
      );
    });
    if (!rowResult || rowResult.rows.length === 0) {
      return { found: false, error: "Report not found." };
    }
    const row = rowResult.rows[0] as {
      report_id: string;
      year: number | string;
      status: ReportStatus;
      current_step: string | null;
      summary: unknown;
      error: string | null;
      refusal_reason: string | null;
      approved_by: string | null;
    };

    let workflowStatus: string | null = null;
    let workflowError: string | null = null;
    if (env.REPORTS_WORKFLOW) {
      try {
        const instance = await env.REPORTS_WORKFLOW.get(runId);
        const live = await instance.status();
        workflowStatus = live?.status ?? null;
        workflowError = live?.error?.message ?? null;
      } catch {
        workflowStatus = null;
      }
    }

    const parsedSummary = parseStoredSummary(row.summary);
    const report: ReportStatusView = {
      runId,
      reportId: row.report_id,
      year: Number(row.year),
      status: row.status,
      currentStep: row.current_step ?? null,
      workflowStatus,
      error: row.error ?? workflowError,
      reason: row.refusal_reason ?? null,
      approvedBy: row.approved_by ?? null,
      finished: FINISHED_REPORT_STATUSES.has(row.status),
      summary:
        parsedSummary &&
        row.status !== "failed" &&
        row.status !== "refused" &&
        row.status !== "expired"
          ? shortReportSummary(parsedSummary)
          : null,
    };
    return { found: true, report };
  } catch (err) {
    logPgErrorCode("get report status", err);
    return { found: false, error: "Could not read report status. Please try again." };
  }
}

export function formatReportStatusText(report: ReportStatusView): string {
  const lines: string[] = [];
  lines.push(
    `Report ${report.runId} (${report.year}): ${report.finished ? "finished" : "in progress"} (status: ${report.status}).`
  );
  lines.push(`Current step: ${report.currentStep ?? "unknown"}.`);
  if (report.workflowStatus) {
    lines.push(`Workflow status: ${report.workflowStatus}.`);
  }
  if (report.error) lines.push(`Error: ${report.error}`);
  if (report.reason) lines.push(`Reason: ${report.reason}`);
  if (report.approvedBy) lines.push(`Approved by: ${report.approvedBy}.`);
  if (report.summary) {
    const s = report.summary;
    lines.push(
      `Summary: revenue ${s.totalRevenue} ${s.currency}, units ${s.totalUnits}, products ${s.productCount}, customers ${s.customerCount}.`
    );
    if (s.topProducts.length > 0) {
      lines.push(
        `Top products: ${s.topProducts
          .map((p) => `${p.name} (${p.revenue} ${s.currency}, ${p.units} units)`)
          .join("; ")}.`
      );
    }
    if (s.topCustomers.length > 0) {
      lines.push(
        `Top customers: ${s.topCustomers
          .map((c) => `${c.name} (${c.revenue} ${s.currency}, ${c.units} units)`)
          .join("; ")}.`
      );
    }
  }
  return lines.join("\n");
}

export interface ApproveReportResult {
  ok: boolean;
  message: string;
  alreadyPublished?: boolean;
  error?: string;
}

export async function runApproveReport(
  env: SalesReportEnv,
  tenantCtx: TenantContext,
  router: TenantRouter,
  runId: string,
  options: SalesReportToolOptions = {}
): Promise<ApproveReportResult> {
  if (tenantCtx.role !== "admin") {
    return {
      ok: false,
      error: "Forbidden: Only company admins can approve reports.",
      message: "Forbidden: Only company admins can approve reports.",
    };
  }

  const ctx = withRequestId(tenantCtx);
  const runInTenant = makeTenantRunner(router, options);

  let row: {
    status: ReportStatus;
    started_by: string;
    refusal_reason: string | null;
    error: string | null;
  };
  try {
    const result = await runInTenant(ctx, async (client) => {
      return await client.query(
        `SELECT status, started_by, refusal_reason, error
         FROM public.reports
         WHERE org_id = $1 AND report_id = $2`,
        [ctx.orgId, runId]
      );
    });
    if (!result || result.rows.length === 0) {
      return {
        ok: false,
        error: "Report not found.",
        message: "Report not found.",
      };
    }
    row = result.rows[0];
  } catch (err) {
    logPgErrorCode("approve report lookup", err);
    return {
      ok: false,
      error: "Could not read the report. Please try again.",
      message: "Could not read the report. Please try again.",
    };
  }

  if (row.status === "published") {
    return {
      ok: true,
      alreadyPublished: true,
      message: `Report ${runId} is already published.`,
    };
  }
  if (row.status !== "awaiting_approval") {
    const detail = row.refusal_reason ?? row.error ?? "";
    const suffix = detail ? ` ${detail}` : "";
    return {
      ok: false,
      error: `Report ${runId} is not awaiting approval (status: ${row.status}).${suffix}`,
      message: `Report ${runId} is not awaiting approval (status: ${row.status}).${suffix}`,
    };
  }
  if (!env.REPORTS_WORKFLOW) {
    return {
      ok: false,
      error: "Report Workflow binding is not configured.",
      message: "Report Workflow binding is not configured.",
    };
  }

  const payload: ApprovalEventPayload = {
    approverUserId: ctx.userId,
    orgId: ctx.orgId,
    reportId: runId,
  };
  try {
    const instance = await env.REPORTS_WORKFLOW.get(runId);
    await instance.sendEvent({ type: SALES_REPORT_APPROVAL_EVENT, payload });
  } catch (err) {
    logPgErrorCode("approve report send event", err);
    return {
      ok: false,
      error: "Could not send the approval event. The report may have finished or the Workflow is unavailable.",
      message: "Could not send the approval event. The report may have finished or the Workflow is unavailable.",
    };
  }

  return {
    ok: true,
    message:
      `Approval sent for report ${runId}. Publishing will proceed only after the approver's admin role and the starter's membership are re-checked.`,
  };
}
