import type {
  CallToolResult,
  McpServer,
  ServerContext,
  ServerExtensionContext,
} from "@modelcontextprotocol/server";
import {
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import {
  MissingRequiredClientCapabilityError,
  ProtocolError,
  ProtocolErrorCode,
} from "@modelcontextprotocol/server";
import {
  TasksExtension,
  type CreateTaskParams,
  type DetailedTask,
  type InputRequests,
  type InputResponses,
  type Task,
  type TaskAccess,
  type TaskStore,
} from "@modelcontextprotocol/server/ext/tasks";
import type { Client } from "pg";
import { z } from "zod";
import { resolveTenantContext, newRequestId, type TenantContext } from "./tenant";
import { forTenantWithRouter, type TenantRouter } from "./tenant-router";
import {
  SALES_REPORT_CONFIRMATION_EVENT,
  SALES_REPORT_CONFIRMATION_INPUT_KEY,
  SALES_REPORT_MAX_MONTHS,
  SALES_REPORT_TASK_POLL_INTERVAL_MS,
  SALES_REPORT_TASK_TTL_MS,
  resolveSalesReportRange,
  type ConfirmationEventPayload,
  type RunInTenant,
  type SalesReportEnv,
  type SalesReportParams,
} from "./sales-reports";

/**
 * Tasks extension identifier from the 2026-07-28 specification.
 * The server advertises it in its capabilities (including `server/discover`)
 * and checks the per-request client capability before creating or serving a task.
 */
export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

/** Per-request capabilities key clients send in `params._meta` (2026-07-28). */
const CLIENT_CAPABILITIES_META_KEY = "io.modelcontextprotocol/clientCapabilities";

/** JSON-RPC error code for a required client capability the client did not declare. */
export const MISSING_REQUIRED_CLIENT_CAPABILITY = -32021;

/** Task tool name: the Tasks-backed entry point for sales reports. */
export const TASK_TOOL_NAME = "generate_sales_report";

const TERMINAL_TASK_STATUSES = new Set(["completed", "failed", "cancelled"]);
const CONFIRMATION_ANSWER_TIMEOUT_REASON =
  "Could not deliver the confirmation answer to the report Workflow.";

export interface TasksDeps {
  runInTenant?: RunInTenant;
  resolveTenant?: (
    env: { DB: any },
    userId: string,
    requestId: string
  ) => Promise<TenantContext | null>;
  now?: () => number;
}

export interface RegisterTasksOptions {
  env: SalesReportEnv;
  tenant: TenantContext;
  /** Shared Tasks extension instance installed on the McpServer. */
  extension: TasksExtension;
  /** Shared per-user write guard, called once per task start. */
  rateLimit?: () => Promise<CallToolResult | null>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * True only when THIS request's per-request client capabilities declare the
 * Tasks extension. Prior declarations or query parameters never count: the
 * spec requires support to be declared on the request that would get a task.
 */
export function clientDeclaresTasks(meta: unknown): boolean {
  if (!isRecord(meta)) return false;
  const clientCapabilities = meta[CLIENT_CAPABILITIES_META_KEY];
  if (!isRecord(clientCapabilities)) return false;
  const extensions = clientCapabilities.extensions;
  if (!isRecord(extensions)) return false;
  return isRecord(extensions[TASKS_EXTENSION]);
}

/**
 * True when this request declares form elicitation support. A bare
 * `elicitation: {}` declaration counts as form support, matching the SDK's
 * capability matching for pre-mode clients.
 */
export function clientSupportsElicitationForm(meta: unknown): boolean {
  if (!isRecord(meta)) return false;
  const clientCapabilities = meta[CLIENT_CAPABILITIES_META_KEY];
  if (!isRecord(clientCapabilities)) return false;
  const elicitation = clientCapabilities.elicitation;
  if (!isRecord(elicitation)) return false;
  if (elicitation.form !== undefined) return isRecord(elicitation.form);
  return elicitation.url === undefined;
}

/**
 * -32021 error the spec requires when a Tasks method (`tasks/get`,
 * `tasks/update`, `tasks/cancel`) is called by a client that did not declare
 * the extension on that request.
 */
export function missingTasksCapabilityError(): MissingRequiredClientCapabilityError {
  return new MissingRequiredClientCapabilityError(
    { requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } } },
    "Missing required client capability"
  );
}

export function missingElicitationFormCapabilityError(): MissingRequiredClientCapabilityError {
  return new MissingRequiredClientCapabilityError(
    { requiredCapabilities: { elicitation: { form: {} } } },
    "Sales reports longer than 12 months require form elicitation confirmation, which this client did not declare"
  );
}

interface TaskRow {
  org_id: string;
  task_id: string;
  started_by: string;
  year: number | string;
  months: number | string;
  status: Task["status"];
  status_message: string | null;
  input_requests: unknown;
  input_responses: unknown;
  result: unknown;
  error: unknown;
  ttl_ms: number | string | null;
  poll_interval_ms: number | string | null;
  created_at: string | Date;
  updated_at: string | Date;
}

function parseJson(value: unknown): unknown {
  if (value == null) return null;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value;
}

function toMillis(value: string | Date): number {
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

function iso(value: string | Date): string {
  return new Date(toMillis(value)).toISOString();
}

function toNumber(value: number | string | null): number | null {
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function rowToTask(row: TaskRow): Task {
  return {
    taskId: row.task_id,
    status: row.status,
    ...(row.status_message != null ? { statusMessage: row.status_message } : {}),
    createdAt: iso(row.created_at),
    lastUpdatedAt: iso(row.updated_at),
    ttlMs: toNumber(row.ttl_ms),
    ...(toNumber(row.poll_interval_ms) != null
      ? { pollIntervalMs: toNumber(row.poll_interval_ms)! }
      : {}),
  };
}

function rowToDetailed(row: TaskRow): DetailedTask {
  const base = {
    taskId: row.task_id,
    ...(row.status_message != null ? { statusMessage: row.status_message } : {}),
    createdAt: iso(row.created_at),
    lastUpdatedAt: iso(row.updated_at),
    ttlMs: toNumber(row.ttl_ms),
    ...(toNumber(row.poll_interval_ms) != null
      ? { pollIntervalMs: toNumber(row.poll_interval_ms)! }
      : {}),
  };
  switch (row.status) {
    case "completed": {
      const result = parseJson(row.result);
      return {
        ...base,
        status: "completed",
        result: isRecord(result) ? result : { content: [] },
      };
    }
    case "failed": {
      const parsed = parseJson(row.error);
      const error = isRecord(parsed) && typeof parsed.code === "number" && typeof parsed.message === "string"
        ? { code: parsed.code, message: parsed.message, ...(parsed.data !== undefined ? { data: parsed.data } : {}) }
        : { code: -32603, message: row.status_message ?? "Task failed" };
      return { ...base, status: "failed", error };
    }
    case "input_required": {
      const requests = parseJson(row.input_requests);
      return {
        ...base,
        status: "input_required",
        inputRequests: isRecord(requests) ? (requests as InputRequests) : {},
      };
    }
    case "cancelled":
      return { ...base, status: "cancelled" };
    case "working":
    default:
      return { ...base, status: "working" };
  }
}

function errorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "Unknown error";
  const trimmed = raw.trim() || "Unknown error";
  return trimmed.length > 1000 ? `${trimmed.slice(0, 997)}...` : trimmed;
}

function logTaskError(context: string, err: unknown): void {
  const code =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code ?? "unknown")
      : "error";
  console.error(`[tasks] ${context} code=${code}`);
}

interface NormalizedElicitationResponse {
  action: "accept" | "decline" | "cancel";
  content?: { confirm?: boolean };
}

function validateConfirmationResponse(
  key: string,
  response: unknown
): NormalizedElicitationResponse {
  if (!isRecord(response)) {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      `inputResponses["${key}"] is not a valid elicitation/create result`
    );
  }
  const action = response.action;
  if (action !== "accept" && action !== "decline" && action !== "cancel") {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      `inputResponses["${key}"] is not a valid elicitation/create result`
    );
  }
  if (action === "accept") {
    if (!isRecord(response.content) || typeof response.content.confirm !== "boolean") {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        `inputResponses["${key}"] is not a valid elicitation/create result`
      );
    }
    return { action, content: { confirm: response.content.confirm } };
  }
  return { action };
}

/**
 * Tasks extension using Workflow-backed task records in Postgres.
 *
 * Task ID is the Workflow instance ID (the report ID). Every task query is
 * scoped by the caller's company AND starter, so another company or another
 * user cannot read, answer or cancel it even when the SDK's default principal
 * is absent or shared by an OAuth client.
 */
class WorkflowTaskStore implements TaskStore {
  private readonly env: SalesReportEnv;
  private readonly tenant: TenantContext;
  private readonly router: TenantRouter;
  private readonly deps: TasksDeps;

  constructor(
    env: SalesReportEnv,
    tenant: TenantContext,
    router: TenantRouter,
    deps: TasksDeps
  ) {
    this.env = env;
    this.tenant = tenant;
    this.router = router;
    this.deps = deps;
  }

  private get requestId(): string {
    return this.tenant.requestId || newRequestId();
  }

  private async runInTenant<T>(ctx: TenantContext, fn: (client: Client) => Promise<T>): Promise<T> {
    if (this.deps.runInTenant) return await this.deps.runInTenant(ctx, fn);
    return await forTenantWithRouter(this.router, ctx, fn);
  }

  private async resolveCaller(): Promise<TenantContext | null> {
    const resolver = this.deps.resolveTenant ?? resolveTenantContext;
    return await resolver(this.env, this.tenant.userId, this.requestId);
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private isExpired(row: TaskRow): boolean {
    const ttl = toNumber(row.ttl_ms);
    if (ttl === null) return false;
    const created = toMillis(row.created_at);
    return this.now() >= created + ttl;
  }

  private async selectTaskRow(taskId: string): Promise<TaskRow | null> {
    const result = await this.runInTenant(this.tenant, async (client) => {
      return await client.query(
        `SELECT org_id, task_id, started_by, year, months, status, status_message,
                input_requests, input_responses, result, error, ttl_ms, poll_interval_ms,
                created_at, updated_at
         FROM public.sales_report_tasks
         WHERE org_id = $1 AND task_id = $2 AND started_by = $3`,
        [this.tenant.orgId, taskId, this.tenant.userId]
      );
    });
    const row = result?.rows?.[0] as TaskRow | undefined;
    return row ?? null;
  }

  private async terminateWorkflow(taskId: string): Promise<void> {
    if (!this.env.REPORTS_WORKFLOW) return;
    try {
      const instance = await this.env.REPORTS_WORKFLOW.get(taskId);
      await instance.terminate();
    } catch (err) {
      logTaskError("terminate workflow", err);
    }
  }

  private async markTaskAndReportFailed(taskId: string, reason: string): Promise<void> {
    await this.runInTenant(this.tenant, async (client) => {
      await client.query(
        `UPDATE public.reports
         SET status = 'failed',
             current_step = 'failed',
             error = $3,
             updated_at = now()
         WHERE org_id = $1 AND report_id = $2
           AND status NOT IN ('published', 'refused', 'expired', 'failed')`,
        [this.tenant.orgId, taskId, reason]
      );
      await client.query(
        `UPDATE public.sales_report_tasks
         SET status = 'failed',
             status_message = $3,
             error = $4::jsonb,
             result = NULL,
             updated_at = now()
         WHERE org_id = $1 AND task_id = $2
           AND status NOT IN ('completed', 'failed', 'cancelled')`,
        [
          this.tenant.orgId,
          taskId,
          reason,
          JSON.stringify({ code: -32603, message: reason }),
        ]
      );
    });
  }

  private async cancelActiveTask(taskId: string, reason: string): Promise<boolean> {
    const cancelled = await this.runInTenant(this.tenant, async (client) => {
      const taskUpdate = await client.query(
        `UPDATE public.sales_report_tasks
         SET status = 'cancelled',
             status_message = $4,
             input_requests = NULL,
             result = NULL,
             error = NULL,
             updated_at = now()
         WHERE org_id = $1 AND task_id = $2 AND started_by = $3
           AND status NOT IN ('completed', 'failed', 'cancelled')`,
        [this.tenant.orgId, taskId, this.tenant.userId, reason]
      );
      if (Number(taskUpdate?.rowCount ?? 0) === 0) return false;
      await client.query(
        `UPDATE public.reports
         SET status = 'refused',
             current_step = 'cancelled',
             refusal_reason = $3,
             error = NULL,
             updated_at = now()
         WHERE org_id = $1 AND report_id = $2
           AND status NOT IN ('published', 'refused', 'expired', 'failed')`,
        [this.tenant.orgId, taskId, reason]
      );
      return true;
    });
    if (cancelled) await this.terminateWorkflow(taskId);
    return Boolean(cancelled);
  }

  async create(params: CreateTaskParams): Promise<Task> {
    const context = isRecord(params.context) ? params.context : {};
    const reportId =
      typeof context.reportId === "string" && context.reportId.length > 0
        ? context.reportId
        : crypto.randomUUID();
    const year = typeof context.year === "number" ? context.year : 2024;
    const months = typeof context.months === "number" ? context.months : 12;
    const range = resolveSalesReportRange(year, months);
    const ttlMs = params.ttlMs ?? SALES_REPORT_TASK_TTL_MS;
    const pollIntervalMs = params.pollIntervalMs ?? SALES_REPORT_TASK_POLL_INTERVAL_MS;

    await this.runInTenant(this.tenant, async (client) => {
      await client.query(
        `INSERT INTO public.sales_report_tasks
          (org_id, task_id, started_by, year, months, status, status_message, ttl_ms, poll_interval_ms)
         VALUES ($1, $2, $3, $4, $5, 'working', 'Starting report', $6, $7)`,
        [
          this.tenant.orgId,
          reportId,
          this.tenant.userId,
          year,
          months,
          ttlMs,
          pollIntervalMs,
        ]
      );
      await client.query(
        `INSERT INTO public.reports
          (org_id, report_id, started_by, year, status, current_step)
         VALUES ($1, $2, $3, $4, 'queued', 'queued')`,
        [this.tenant.orgId, reportId, this.tenant.userId, year]
      );
    });

    const initialRow = await this.selectTaskRow(reportId);
    if (!initialRow) {
      throw new Error("Could not create the report task record.");
    }

    const workflowParams: SalesReportParams = {
      orgId: this.tenant.orgId,
      userId: this.tenant.userId,
      requestId: this.requestId,
      reportId,
      year,
      ...(range.months !== 12 ? { months: range.months } : {}),
    };

    let startFailureReason: string | null = null;
    if (!this.env.REPORTS_WORKFLOW) {
      startFailureReason = "Report Workflow binding is not configured.";
    } else {
      try {
        await this.env.REPORTS_WORKFLOW.create({ id: reportId, params: workflowParams });
      } catch (err) {
        startFailureReason = "Report Workflow could not be started.";
        logTaskError("start workflow create", err);
      }
    }

    if (startFailureReason) {
      try {
        await this.markTaskAndReportFailed(reportId, startFailureReason);
      } catch (err) {
        logTaskError("mark start failed", err);
      }
      const failedRow = (await this.selectTaskRow(reportId)) ?? {
        ...initialRow,
        status: "failed" as const,
        status_message: startFailureReason,
        error: { code: -32603, message: startFailureReason },
      };
      return rowToTask(failedRow);
    }

    return rowToTask(initialRow);
  }

  async get(taskId: string, _access?: TaskAccess): Promise<DetailedTask | undefined> {
    if (typeof taskId !== "string" || taskId.length === 0) return undefined;
    const row = await this.selectTaskRow(taskId);
    if (!row || this.isExpired(row)) return undefined;
    return rowToDetailed(row);
  }

  async update(
    taskId: string,
    inputResponses: InputResponses,
    _access?: TaskAccess
  ): Promise<boolean> {
    if (typeof taskId !== "string" || taskId.length === 0) return false;
    const row = await this.selectTaskRow(taskId);
    if (!row || this.isExpired(row)) return false;
    if (TERMINAL_TASK_STATUSES.has(row.status)) return true;

    // Check membership when the answer arrives. A removed user's answer must
    // not continue the report, even if it somehow reached the store.
    const caller = await this.resolveCaller();
    if (!caller || caller.orgId !== this.tenant.orgId) {
      const reason = !caller
        ? "The report starter is no longer a member of this company."
        : "The report starter no longer belongs to this company.";
      await this.cancelActiveTask(taskId, reason);
      return true;
    }

    if (row.status !== "input_required") return true;
    const requests = parseJson(row.input_requests);
    if (!isRecord(requests)) return true;
    const existingResponses = isRecord(parseJson(row.input_responses))
      ? (parseJson(row.input_responses) as Record<string, unknown>)
      : {};

    const accepted: Record<string, NormalizedElicitationResponse> = {};
    for (const [key, response] of Object.entries(inputResponses ?? {})) {
      if (!Object.hasOwn(requests, key) || Object.hasOwn(existingResponses, key)) continue;
      if (key !== SALES_REPORT_CONFIRMATION_INPUT_KEY) {
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          `inputResponses["${key}"] is not a valid elicitation/create result`
        );
      }
      accepted[key] = validateConfirmationResponse(key, response);
    }
    if (Object.keys(accepted).length === 0) return true;

    const merged = { ...existingResponses, ...accepted } as Record<string, unknown>;
    const allAnswered = Object.keys(requests).every((key) => Object.hasOwn(merged, key));
    const updated = await this.runInTenant(this.tenant, async (client) => {
      return await client.query(
        `UPDATE public.sales_report_tasks
         SET input_responses = $3::jsonb,
             status = $4,
             status_message = $5,
             updated_at = now()
         WHERE org_id = $1 AND task_id = $2
           AND status = 'input_required'`,
        [
          this.tenant.orgId,
          taskId,
          JSON.stringify(merged),
          allAnswered ? "working" : "input_required",
          allAnswered
            ? "Confirmation received; checking authority"
            : "Waiting for confirmation",
        ]
      );
    });
    if (Number(updated?.rowCount ?? 0) === 0) return true;

    if (!allAnswered) return true;
    const confirmation = accepted[SALES_REPORT_CONFIRMATION_INPUT_KEY];
    if (!confirmation) return true;

    const inputResponsesForEvent: ConfirmationEventPayload["inputResponses"] = {
      [SALES_REPORT_CONFIRMATION_INPUT_KEY]: {
        action: confirmation.action,
        ...(confirmation.content ? { content: confirmation.content } : {}),
      },
    };
    const payload: ConfirmationEventPayload = {
      orgId: this.tenant.orgId,
      reportId: taskId,
      userId: row.started_by,
      confirmed: confirmation.action === "accept" && confirmation.content?.confirm === true,
      answerUserId: this.tenant.userId,
      inputResponses: inputResponsesForEvent,
    };

    try {
      if (!this.env.REPORTS_WORKFLOW) {
        throw new Error("Report Workflow binding is not configured.");
      }
      const instance = await this.env.REPORTS_WORKFLOW.get(taskId);
      await instance.sendEvent({
        type: SALES_REPORT_CONFIRMATION_EVENT,
        payload,
      });
    } catch (err) {
      logTaskError("send confirmation event", err);
      await this.markTaskAndReportFailed(taskId, CONFIRMATION_ANSWER_TIMEOUT_REASON);
    }
    return true;
  }

  async cancel(taskId: string, _access?: TaskAccess): Promise<boolean> {
    if (typeof taskId !== "string" || taskId.length === 0) return false;
    const row = await this.selectTaskRow(taskId);
    if (!row || this.isExpired(row)) return false;
    if (TERMINAL_TASK_STATUSES.has(row.status)) return true;
    return await this.cancelActiveTask(taskId, "Report cancelled by the user.");
  }
}

export function registerTasks(server: McpServer, opts: RegisterTasksOptions): void {
  registerAppTool(
    server,
    TASK_TOOL_NAME,
    {
      title: "Generate Sales Report (Task)",
      description:
        "Start a durable sales report for the signed-in user's company and return a Task instead of blocking. " +
        "The task ID is the report Workflow ID. Tasks-capable clients poll tasks/get for progress; clients that do not declare the Tasks extension must use start_sales_report (12 months or fewer). " +
        "year is the ending calendar year and months is the number of calendar months ending December 31 of that year; months greater than 12 require the user's form elicitation confirmation. " +
        "The Workflow reads orders in pages, computes monthly, product and customer totals, saves the report, and waits for an admin's approval via approve_report.",
      inputSchema: z.object({
        year: z
          .number()
          .int()
          .min(2000)
          .max(2100)
          .optional()
          .default(2024)
          .describe("Ending calendar year (2000-2100, default 2024)"),
        months: z
          .number()
          .int()
          .min(1)
          .max(SALES_REPORT_MAX_MONTHS)
          .optional()
          .default(12)
          .describe(
            "Number of calendar months ending December 31 of year (1-60, default 12). Over 12 months needs form elicitation confirmation."
          ),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: "ui://task-status.html" } },
    },
    async (
      { year, months }: { year: number; months: number },
      ctx: ServerContext
    ) => {
      const limited = opts.rateLimit ? await opts.rateLimit() : null;
      if (limited) return limited;

      const envelope = ctx.mcpReq.envelope;
      if (!clientDeclaresTasks(envelope)) {
        return {
          content: [
            {
              type: "text",
              text:
                "generate_sales_report requires a client that declares the Tasks extension. " +
                "Use start_sales_report for reports of 12 months or fewer; longer reports need a Tasks-capable client with form elicitation confirmation.",
            },
          ],
          isError: true,
        } satisfies CallToolResult;
      }
      if (months > 12 && !clientSupportsElicitationForm(envelope)) {
        throw missingElicitationFormCapabilityError();
      }

      const range = resolveSalesReportRange(year, months);
      return await opts.extension.create(ctx, {
        ttlMs: SALES_REPORT_TASK_TTL_MS,
        pollIntervalMs: SALES_REPORT_TASK_POLL_INTERVAL_MS,
        context: {
          reportId: crypto.randomUUID(),
          year,
          months,
          range,
        },
      });
    }
  );
}

/**
 * The SDK's extension checks only that the extension key is present, so a
 * malformed declaration such as `tasks: false` would pass. Keep the strict
 * object-shaped check from clientDeclaresTasks for tools/call and tasks/*.
 */
class StrictTasksExtension extends TasksExtension {
  override setup(ctx: ServerExtensionContext): void {
    super.setup(ctx);
    for (const method of ["tasks/get", "tasks/update", "tasks/cancel"]) {
      ctx.use(method, async (request, requestCtx, next) => {
        const envelope = requestCtx.mcpReq.envelope;
        if (envelope !== undefined && !clientDeclaresTasks(envelope)) {
          throw missingTasksCapabilityError();
        }
        return next(request, requestCtx);
      });
    }
  }
}

export function createTasksExtension(
  env: SalesReportEnv,
  tenant: TenantContext,
  router: TenantRouter,
  deps: TasksDeps = {}
): TasksExtension {
  const taskStore = new WorkflowTaskStore(env, tenant, router, deps);
  return new StrictTasksExtension(taskStore, {
    defaultTtlMs: SALES_REPORT_TASK_TTL_MS,
    defaultPollIntervalMs: SALES_REPORT_TASK_POLL_INTERVAL_MS,
  });
}
