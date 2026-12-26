import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import type { Client } from "pg";
import {
  resolveTenantContext,
  type TenantContext,
  type Tier,
} from "./tenant";
import { TenantRouter, forTenantWithRouter } from "./tenant-router";
import {
  SALES_REPORT_APPROVAL_EVENT,
  SALES_REPORT_APPROVAL_TIMEOUT,
  SALES_REPORT_MAX_PAGES,
  SALES_REPORT_PAGE_SIZE,
  SALES_REPORT_STEP_CONFIG,
  aggregateOrderLines,
  buildSalesReportSummary,
  mergeCustomerTotals,
  mergeMonthlyTotals,
  mergeProductTotals,
  parseStoredSummary,
  type ApprovalEventPayload,
  type CustomerTotal,
  type MonthlyTotals,
  type OrderCursor,
  type OrderLineRow,
  type PagePartialTotals,
  type ProductTotal,
  type ReportStatus,
  type RunInTenant,
  type SalesReportEnv,
  type SalesReportParams,
  type SalesReportSummary,
} from "./sales-reports";

export interface SalesReportDeps {
  runInTenant?: RunInTenant;
  resolveTenant?: (
    env: { DB: any },
    userId: string,
    requestId: string
  ) => Promise<TenantContext | null>;
  getTier?: (env: { DB: any }, orgId: string) => Promise<Tier>;
  pageSize?: number;
  maxPages?: number;
}

type AccessResult =
  | { ok: true; ctx: TenantContext }
  | { ok: false; reason: string };

type PageStepResult =
  | { ok: false; reason: string }
  | {
      ok: true;
      lineCount: number;
      nextCursor: OrderCursor | null;
      totals: PagePartialTotals;
    };

type SaveStepResult =
  | { ok: false; reason: string }
  | { ok: true; summary: SalesReportSummary };

type PublishStepResult =
  | { ok: false; status: "refused" | "failed"; reason: string }
  | { ok: true; summary: SalesReportSummary; alreadyPublished: boolean };

type ApprovalCheckResult =
  | { ok: true; event: ApprovalEventPayload; starter: TenantContext }
  | { ok: false; reason: string };

type VerifyApprovalResult = { ok: true } | { ok: false; reason: string };

export type SalesReportOutcome =
  | { status: "published"; summary: SalesReportSummary }
  | { status: "refused" | "expired" | "failed"; reason: string };

function errorMessage(err: unknown): string {
  const raw =
    err instanceof Error ? err.message : typeof err === "string" ? err : "Unknown error";
  const trimmed = raw.trim() || "Unknown error";
  return trimmed.length > 1000 ? `${trimmed.slice(0, 997)}...` : trimmed;
}

function logWorkflowError(context: string, err: unknown): void {
  const code =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code ?? "unknown")
      : "error";
  console.error(`[sales-reports] ${context} code=${code}`);
}

async function resolveAccess(
  env: SalesReportEnv,
  params: SalesReportParams,
  deps: SalesReportDeps
): Promise<AccessResult> {
  const resolver = deps.resolveTenant ?? resolveTenantContext;
  const ctx = await resolver(env, params.userId, params.requestId);
  if (!ctx) {
    return { ok: false, reason: "The report starter is no longer a member of this company." };
  }
  if (ctx.orgId !== params.orgId) {
    return { ok: false, reason: "The report starter no longer belongs to this company." };
  }
  return { ok: true, ctx };
}

async function contextForOrgWrite(
  env: SalesReportEnv,
  params: SalesReportParams,
  deps: SalesReportDeps
): Promise<TenantContext> {
  const tierGetter = deps.getTier ?? TenantRouter.getTier;
  const tier = await tierGetter(env, params.orgId);
  return {
    orgId: params.orgId,
    userId: params.userId,
    role: "system",
    tier,
    requestId: params.requestId,
  };
}

async function runInTenantFor(
  env: SalesReportEnv,
  ctx: TenantContext,
  fn: (client: Client) => Promise<any>,
  deps: SalesReportDeps
): Promise<any> {
  if (deps.runInTenant) return deps.runInTenant(ctx, fn);
  return forTenantWithRouter(new TenantRouter(env), ctx, fn);
}

async function checkApprovalAuthority(
  event: ApprovalEventPayload | null,
  env: SalesReportEnv,
  params: SalesReportParams,
  deps: SalesReportDeps
): Promise<ApprovalCheckResult> {
  if (
    !event ||
    typeof event !== "object" ||
    typeof event.approverUserId !== "string" ||
    event.approverUserId.length === 0 ||
    event.orgId !== params.orgId ||
    event.reportId !== params.reportId
  ) {
    return { ok: false, reason: "Approval event did not match this report." };
  }

  // Fresh D1 checks. A transient D1 error throws so the calling step retries.
  const resolveUser = deps.resolveTenant ?? resolveTenantContext;
  const approver = await resolveUser(env, event.approverUserId, params.requestId);
  if (!approver || approver.orgId !== params.orgId || approver.role !== "admin") {
    return {
      ok: false,
      reason: "The approver is no longer an admin of this company.",
    };
  }
  const starter = await resolveUser(env, params.userId, params.requestId);
  if (!starter || starter.orgId !== params.orgId) {
    return {
      ok: false,
      reason: "The report starter is no longer a member of this company.",
    };
  }
  return { ok: true, event, starter };
}

function cursorFromRow(row: OrderLineRow): OrderCursor {
  return {
    orderDate: String(row.order_date),
    orderId: String(row.order_id),
    productId: String(row.product_id),
  };
}

async function queryOrderLines(
  client: Client,
  orgId: string,
  year: number,
  cursor: OrderCursor | null,
  pageSize: number
): Promise<OrderLineRow[]> {
  const params: unknown[] = [
    orgId,
    `${year}-01-01`,
    `${year + 1}-01-01`,
    pageSize,
  ];
  let cursorClause = "";
  if (cursor) {
    cursorClause =
      "AND (o.order_date, o.order_id, oi.product_id) > ($5::date, $6::text, $7::bigint)";
    params.push(cursor.orderDate, cursor.orderId, cursor.productId);
  }

  const result = await client.query(
    `SELECT
       to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
       o.order_id,
       o.customer_id::text AS customer_id,
       c.name AS customer_name,
       oi.product_id::text AS product_id,
       p.name AS product_name,
       oi.quantity::int AS quantity,
       (oi.quantity * oi.unit_price)::numeric(14,2)::text AS line_total
     FROM public.order_items oi
     JOIN public.orders o
       ON o.org_id = oi.org_id AND o.order_id = oi.order_id
     JOIN public.customers c
       ON c.org_id = o.org_id AND c.customer_id = o.customer_id
     JOIN public.products p
       ON p.org_id = oi.org_id AND p.product_id = oi.product_id
     WHERE oi.org_id = $1
       AND o.order_date >= $2::date
       AND o.order_date < $3::date
       ${cursorClause}
     ORDER BY o.order_date, o.order_id, oi.product_id
     LIMIT $4`,
    params
  );
  return (result.rows ?? []) as OrderLineRow[];
}

async function markReportTerminal(
  step: WorkflowStep,
  env: SalesReportEnv,
  params: SalesReportParams,
  status: "refused" | "expired" | "failed",
  reason: string,
  deps: SalesReportDeps
): Promise<void> {
  await step.do("mark_report_terminal", SALES_REPORT_STEP_CONFIG, async () => {
    const ctx = await contextForOrgWrite(env, params, deps);
    await runInTenantFor(
      env,
      ctx,
      async (client) => {
        if (status === "failed") {
          await client.query(
            `UPDATE public.reports
             SET status = 'failed',
                 current_step = 'failed',
                 error = $3,
                 updated_at = now()
             WHERE org_id = $1 AND report_id = $2 AND status <> 'published'`,
            [params.orgId, params.reportId, reason]
          );
        } else {
          await client.query(
            `UPDATE public.reports
             SET status = $3,
                 current_step = $3,
                 refusal_reason = $4,
                 error = NULL,
                 updated_at = now()
             WHERE org_id = $1 AND report_id = $2 AND status <> 'published'`,
            [params.orgId, params.reportId, status, reason]
          );
        }
      },
      deps
    );
    return { status };
  });
}

export async function executeSalesReport(
  params: SalesReportParams,
  step: WorkflowStep,
  env: SalesReportEnv,
  deps: SalesReportDeps = {}
): Promise<SalesReportOutcome> {
  const pageSize = deps.pageSize ?? SALES_REPORT_PAGE_SIZE;
  const maxPages = deps.maxPages ?? SALES_REPORT_MAX_PAGES;

  try {
    const initialized = await step.do(
      "initialize_report",
      SALES_REPORT_STEP_CONFIG,
      async () => {
        const access = await resolveAccess(env, params, deps);
        if (!access.ok) return { ok: false as const, reason: access.reason };
        await runInTenantFor(
          env,
          access.ctx,
          async (client) => {
            await client.query(
              `INSERT INTO public.reports
                (org_id, report_id, started_by, year, status, current_step)
               VALUES ($1, $2, $3, $4, 'running', 'initialize_report')
               ON CONFLICT (org_id, report_id) DO UPDATE SET
                 status = 'running',
                 current_step = 'initialize_report',
                 error = NULL,
                 refusal_reason = NULL,
                 updated_at = now()`,
              [params.orgId, params.reportId, params.userId, params.year]
            );
          },
          deps
        );
        return { ok: true as const };
      }
    );

    if (!initialized.ok) {
      await markReportTerminal(step, env, params, "refused", initialized.reason, deps);
      return { status: "refused", reason: initialized.reason };
    }

    const pagePartials: PagePartialTotals[] = [];
    let cursor: OrderCursor | null = null;
    let pageIndex = 0;

    while (true) {
      pageIndex++;
      if (pageIndex > maxPages) {
        const reason = `Report exceeded the maximum of ${maxPages} pages of orders.`;
        await markReportTerminal(step, env, params, "failed", reason, deps);
        return { status: "failed", reason };
      }

      const pageNumber = pageIndex;
      const pageCursor = cursor;
      const page = await step.do(
        `read_orders_page_${pageNumber}`,
        SALES_REPORT_STEP_CONFIG,
        async (): Promise<PageStepResult> => {
          const access = await resolveAccess(env, params, deps);
          if (!access.ok) return { ok: false, reason: access.reason };

          return await runInTenantFor(
            env,
            access.ctx,
            async (client) => {
              const stepName = `read_orders_page_${pageNumber}`;
              await client.query(
                `UPDATE public.reports
                 SET current_step = $3, updated_at = now()
                 WHERE org_id = $1 AND report_id = $2`,
                [params.orgId, params.reportId, stepName]
              );
              const rows = await queryOrderLines(
                client,
                params.orgId,
                params.year,
                pageCursor,
                pageSize
              );
              const totals = aggregateOrderLines(rows);
              const nextCursor =
                rows.length === pageSize ? cursorFromRow(rows[rows.length - 1]) : null;
              return {
                ok: true as const,
                lineCount: rows.length,
                nextCursor,
                totals,
              };
            },
            deps
          );
        }
      );

      if (!page.ok) {
        await markReportTerminal(step, env, params, "refused", page.reason, deps);
        return { status: "refused", reason: page.reason };
      }

      pagePartials.push(page.totals);
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }

    const monthly = await step.do("compute_month_totals", async (): Promise<MonthlyTotals> => {
      return mergeMonthlyTotals(pagePartials, params.year);
    });
    const products = await step.do("compute_product_totals", async (): Promise<ProductTotal[]> => {
      return mergeProductTotals(pagePartials);
    });
    const customers = await step.do(
      "compute_customer_totals",
      async (): Promise<CustomerTotal[]> => {
        return mergeCustomerTotals(pagePartials);
      }
    );
    const summary = buildSalesReportSummary(params, monthly, products, customers);

    const saved = await step.do(
      "save_report",
      SALES_REPORT_STEP_CONFIG,
      async (): Promise<SaveStepResult> => {
        const access = await resolveAccess(env, params, deps);
        if (!access.ok) return { ok: false, reason: access.reason };

        await runInTenantFor(
          env,
          access.ctx,
          async (client) => {
            await client.query(
              `INSERT INTO public.reports
                (org_id, report_id, started_by, year, status, current_step, summary)
               VALUES ($1, $2, $3, $4, 'awaiting_approval', 'awaiting_approval', $5::jsonb)
               ON CONFLICT (org_id, report_id) DO UPDATE SET
                 status = 'awaiting_approval',
                 current_step = 'awaiting_approval',
                 summary = EXCLUDED.summary,
                 error = NULL,
                 refusal_reason = NULL,
                 updated_at = now()`,
              [params.orgId, params.reportId, params.userId, params.year, JSON.stringify(summary)]
            );
          },
          deps
        );
        return { ok: true as const, summary };
      }
    );

    if (!saved.ok) {
      await markReportTerminal(step, env, params, "refused", saved.reason, deps);
      return { status: "refused", reason: saved.reason };
    }

    let approvalEvent: ApprovalEventPayload | null = null;
    let approvalTimedOut = false;
    try {
      const event = await step.waitForEvent<ApprovalEventPayload>("wait_for_approval", {
        type: SALES_REPORT_APPROVAL_EVENT,
        timeout: SALES_REPORT_APPROVAL_TIMEOUT,
      });
      approvalEvent = event.payload;
    } catch {
      approvalTimedOut = true;
    }

    if (approvalTimedOut) {
      const reason = `Approval was not received within ${SALES_REPORT_APPROVAL_TIMEOUT}.`;
      await markReportTerminal(step, env, params, "expired", reason, deps);
      return { status: "expired", reason };
    }

    const verified = await step.do(
      "verify_approval_authority",
      SALES_REPORT_STEP_CONFIG,
      async (): Promise<VerifyApprovalResult> => {
        const check = await checkApprovalAuthority(approvalEvent, env, params, deps);
        return check.ok ? { ok: true } : { ok: false, reason: check.reason };
      }
    );

    if (!verified.ok) {
      await markReportTerminal(step, env, params, "refused", verified.reason, deps);
      return { status: "refused", reason: verified.reason };
    }

    const publish = await step.do(
      "publish_report",
      SALES_REPORT_STEP_CONFIG,
      async (): Promise<PublishStepResult> => {
        // Re-check authority from fresh D1 rows inside publish_report itself,
        // right before the publish write. This deliberately repeats the
        // verify_approval_authority check so a demotion or removal between
        // those steps is caught. Transient D1 errors throw and retry the step.
        const recheck = await checkApprovalAuthority(approvalEvent, env, params, deps);
        if (!recheck.ok) {
          return {
            ok: false as const,
            status: "refused" as const,
            reason: recheck.reason,
          };
        }
        const event = recheck.event;
        const starter = recheck.starter;

        return await runInTenantFor(
          env,
          starter,
          async (client): Promise<PublishStepResult> => {
            const existing = await client.query(
              `SELECT status, summary
               FROM public.reports
               WHERE org_id = $1 AND report_id = $2
               FOR UPDATE`,
              [params.orgId, params.reportId]
            );
            const row = existing.rows?.[0] as
              | { status: ReportStatus; summary: unknown }
              | undefined;
            if (!row) {
              return {
                ok: false as const,
                status: "failed" as const,
                reason: "Report record was not found.",
              };
            }
            const storedSummary = parseStoredSummary(row.summary) ?? summary;
            if (row.status === "published") {
              return {
                ok: true as const,
                summary: storedSummary,
                alreadyPublished: true,
              };
            }
            if (row.status !== "awaiting_approval" && row.status !== "approved") {
              return {
                ok: false as const,
                status: "refused" as const,
                reason: `Report cannot be published from status ${row.status}.`,
              };
            }
            await client.query(
              `UPDATE public.reports
               SET status = 'published',
                   current_step = 'published',
                   approved_by = $3,
                   approved_at = COALESCE(approved_at, now()),
                   published_at = COALESCE(published_at, now()),
                   refusal_reason = NULL,
                   error = NULL,
                   updated_at = now()
               WHERE org_id = $1 AND report_id = $2`,
              [params.orgId, params.reportId, event.approverUserId]
            );
            return {
              ok: true as const,
              summary: storedSummary,
              alreadyPublished: false,
            };
          },
          deps
        );
      }
    );

    if (!publish.ok) {
      await markReportTerminal(step, env, params, publish.status, publish.reason, deps);
      return { status: publish.status, reason: publish.reason };
    }

    return { status: "published", summary: publish.summary };
  } catch (err) {
    logWorkflowError("workflow failed", err);
    const reason = errorMessage(err);
    try {
      await step.do("mark_report_failed", SALES_REPORT_STEP_CONFIG, async () => {
        const ctx = await contextForOrgWrite(env, params, deps);
        await runInTenantFor(
          env,
          ctx,
          async (client) => {
            await client.query(
              `UPDATE public.reports
               SET status = 'failed',
                   current_step = 'failed',
                   error = $3,
                   updated_at = now()
               WHERE org_id = $1 AND report_id = $2 AND status <> 'published'`,
              [params.orgId, params.reportId, reason]
            );
          },
          deps
        );
        return { status: "failed" };
      });
    } catch (markErr) {
      logWorkflowError("mark report failed", markErr);
    }
    throw err;
  }
}

/**
 * Durable sales report Workflow bound as REPORTS_WORKFLOW.
 * Each named step saves its result; all database work is tenant-scoped.
 */
export class GenerateSalesReportWorkflow extends WorkflowEntrypoint<
  SalesReportEnv,
  SalesReportParams
> {
  async run(
    event: Readonly<WorkflowEvent<SalesReportParams>>,
    step: WorkflowStep
  ): Promise<SalesReportOutcome> {
    return executeSalesReport(event.payload, step, this.env);
  }
}
