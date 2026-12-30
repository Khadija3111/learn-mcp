import type { SalesReportDeps } from "../../src/sales-report-workflow";

export type Row = Record<string, any>;

export interface SeedOrderLine {
  org_id: string;
  order_date: string;
  order_id: string;
  customer_id: string;
  customer_name: string;
  product_id: string;
  product_name: string;
  quantity: number;
  unit_price: string;
}

const TERMINAL_REPORTS = new Set(["published", "refused", "expired", "failed"]);
const TERMINAL_TASKS = new Set(["completed", "failed", "cancelled"]);

function compareIds(a: string, b: string): number {
  try {
    const ai = BigInt(a);
    const bi = BigInt(b);
    return ai < bi ? -1 : ai > bi ? 1 : 0;
  } catch {
    return a.localeCompare(b);
  }
}

/**
 * In-memory Postgres stand-in covering the reports, tasks, order count and
 * order-line queries used by the Workflow and the Workflow-backed TaskStore.
 */
export class FakeSalesReportDb {
  reports: Row[] = [];
  tasks: Row[] = [];
  orderLines: SeedOrderLine[] = [];
  queries: string[] = [];
  beforeQuery: ((sql: string, params: any[]) => void | Promise<void>) | null = null;

  client = {
    query: async (sql: string, params: any[] = []) => this.query(sql, params),
  } as any;

  async query(sql: string, params: any[] = []): Promise<{ rows: Row[]; rowCount: number }> {
    if (this.beforeQuery) await this.beforeQuery(sql, params);
    this.queries.push(sql);
    const s = sql.replace(/\s+/g, " ").trim().toLowerCase();

    if (s.startsWith("insert into public.reports")) {
      const [org_id, report_id, started_by, year] = params;
      const isQueued = s.includes("'queued'");
      const isAwaiting = !isQueued && s.includes("'awaiting_approval'");
      const status = isQueued ? "queued" : isAwaiting ? "awaiting_approval" : "running";
      const existing = this.reports.find(
        (r) => r.org_id === org_id && r.report_id === report_id
      );
      const summary = isAwaiting ? JSON.parse(String(params[4])) : existing?.summary ?? null;
      if (existing) {
        if (s.includes("on conflict")) {
          if (TERMINAL_REPORTS.has(existing.status)) {
            return { rows: [], rowCount: 0 };
          }
          existing.status = status;
          existing.current_step = isAwaiting ? "awaiting_approval" : "initialize_report";
          existing.summary = summary;
          existing.error = null;
          existing.refusal_reason = null;
          existing.updated_at = "2026-01-03T00:00:00.000Z";
          return { rows: [{ status }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      this.reports.push({
        org_id,
        report_id,
        started_by,
        year: Number(year),
        status,
        current_step: isAwaiting ? "awaiting_approval" : isQueued ? "queued" : "initialize_report",
        summary,
        error: null,
        refusal_reason: null,
        approved_by: null,
        approved_at: null,
        published_at: null,
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      return {
        rows: s.includes("returning status") ? [{ status }] : [],
        rowCount: 1,
      };
    }

    if (s.startsWith("insert into public.sales_report_tasks")) {
      const [org_id, task_id, started_by, year, months, ttl_ms, poll_interval_ms] = params;
      this.tasks.push({
        org_id,
        task_id,
        started_by,
        year: Number(year),
        months: Number(months),
        status: "working",
        status_message: "Starting report",
        input_requests: null,
        input_responses: null,
        result: null,
        error: null,
        ttl_ms: Number(ttl_ms),
        poll_interval_ms: Number(poll_interval_ms),
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      return { rows: [], rowCount: 1 };
    }

    if (s.startsWith("update public.sales_report_tasks")) {
      const [org_id, task_id] = params;
      const row = this.tasks.find((t) => t.org_id === org_id && t.task_id === task_id);
      if (!row) return { rows: [], rowCount: 0 };
      if (TERMINAL_TASKS.has(row.status) && !s.includes("where")) {
        return { rows: [], rowCount: 0 };
      }
      if (TERMINAL_TASKS.has(row.status)) return { rows: [], rowCount: 0 };

      if (s.includes("set status = 'working', status_message = $3, updated_at = now()")) {
        row.status = "working";
        row.status_message = params[2];
        row.updated_at = "2026-01-03T00:00:00.000Z";
        return { rows: [], rowCount: 1 };
      }
      if (s.includes("set status = 'input_required'")) {
        row.status = "input_required";
        row.status_message = params[2];
        row.input_requests = JSON.parse(String(params[3]));
        row.input_responses = null;
        row.updated_at = "2026-01-03T00:00:00.000Z";
        return { rows: [], rowCount: 1 };
      }
      if (s.includes("status_message = $3, input_responses = $4::jsonb, updated_at")) {
        row.status = "working";
        row.status_message = params[2];
        row.input_responses = JSON.parse(String(params[3]));
        row.updated_at = "2026-01-03T00:00:00.000Z";
        return { rows: [], rowCount: 1 };
      }
      if (s.includes("status_message = $3, input_responses = $4::jsonb")) {
        row.status = "working";
        row.status_message = params[2];
        row.input_responses = JSON.parse(String(params[3]));
        row.updated_at = "2026-01-03T00:00:00.000Z";
        return { rows: [], rowCount: 1 };
      }
      if (s.includes("set status = 'cancelled'")) {
        row.status = "cancelled";
        row.status_message = params[3];
        row.input_requests = null;
        row.result = null;
        row.error = null;
        row.updated_at = "2026-01-03T00:00:00.000Z";
        return { rows: [], rowCount: 1 };
      }
      if (s.includes("set status = 'completed'")) {
        row.status = "completed";
        row.status_message = params[2];
        row.result = JSON.parse(String(params[3]));
        row.error = null;
        row.updated_at = "2026-01-03T00:00:00.000Z";
        return { rows: [], rowCount: 1 };
      }
      if (s.includes("set status = 'failed'")) {
        row.status = "failed";
        row.status_message = params[2];
        row.error = JSON.parse(String(params[3]));
        row.result = null;
        row.updated_at = "2026-01-03T00:00:00.000Z";
        return { rows: [], rowCount: 1 };
      }
      if (s.includes("set status = $3, status_message = $4")) {
        row.status = params[2];
        row.status_message = params[3];
        row.error = params[4] == null ? null : JSON.parse(String(params[4]));
        row.result = null;
        row.updated_at = "2026-01-03T00:00:00.000Z";
        return { rows: [], rowCount: 1 };
      }
      if (s.includes("set input_responses = $3::jsonb, status = $4")) {
        row.input_responses = JSON.parse(String(params[2]));
        row.status = params[3];
        row.status_message = params[4];
        row.updated_at = "2026-01-03T00:00:00.000Z";
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`FakeSalesReportDb does not understand task update: ${s}`);
    }

    if (s.startsWith("update public.reports set current_step = $3")) {
      const [org_id, report_id, current_step] = params;
      const row = this.reports.find(
        (r) => r.org_id === org_id && r.report_id === report_id && !TERMINAL_REPORTS.has(r.status)
      );
      if (row) row.current_step = current_step;
      return { rows: [], rowCount: row ? 1 : 0 };
    }

    if (s.startsWith("update public.reports set status = 'published'")) {
      const [org_id, report_id, approved_by] = params;
      const row = this.reports.find(
        (r) => r.org_id === org_id && r.report_id === report_id
      );
      if (row) {
        row.status = "published";
        row.current_step = "published";
        row.approved_by = approved_by;
        row.approved_at = row.approved_at ?? "2026-01-02T00:00:00.000Z";
        row.published_at = row.published_at ?? "2026-01-02T00:00:00.000Z";
        row.refusal_reason = null;
        row.error = null;
      }
      return { rows: [], rowCount: row ? 1 : 0 };
    }

    if (s.startsWith("update public.reports set status = 'failed'")) {
      const [org_id, report_id, error] = params;
      const row = this.reports.find(
        (r) =>
          r.org_id === org_id &&
          r.report_id === report_id &&
          !TERMINAL_REPORTS.has(r.status)
      );
      if (row) {
        row.status = "failed";
        row.current_step = "failed";
        row.error = error;
      }
      return { rows: [], rowCount: row ? 1 : 0 };
    }

    if (s.startsWith("update public.reports set status = 'refused'")) {
      const [org_id, report_id, refusal_reason] = params;
      const row = this.reports.find(
        (r) =>
          r.org_id === org_id &&
          r.report_id === report_id &&
          !TERMINAL_REPORTS.has(r.status)
      );
      if (row) {
        row.status = "refused";
        row.current_step = "cancelled";
        row.refusal_reason = refusal_reason;
        row.error = null;
      }
      return { rows: [], rowCount: row ? 1 : 0 };
    }

    if (s.startsWith("update public.reports set status = $3")) {
      const [org_id, report_id, status, refusal_reason, current_step] = params;
      const row = this.reports.find(
        (r) =>
          r.org_id === org_id &&
          r.report_id === report_id &&
          !TERMINAL_REPORTS.has(r.status)
      );
      if (row) {
        row.status = status;
        row.current_step = current_step ?? status;
        row.refusal_reason = refusal_reason;
        row.error = null;
      }
      return { rows: [], rowCount: row ? 1 : 0 };
    }

    if (s.startsWith("select ") && s.includes("from public.sales_report_tasks")) {
      const [org_id, task_id, started_by] = params;
      const row = this.tasks.find(
        (t) => t.org_id === org_id && t.task_id === task_id && t.started_by === started_by
      );
      if (!row) return { rows: [], rowCount: 0 };
      return {
        rows: [
          {
            org_id: row.org_id,
            task_id: row.task_id,
            started_by: row.started_by,
            year: row.year,
            months: row.months,
            status: row.status,
            status_message: row.status_message,
            input_requests: row.input_requests,
            input_responses: row.input_responses,
            result: row.result,
            error: row.error,
            ttl_ms: row.ttl_ms,
            poll_interval_ms: row.poll_interval_ms,
            created_at: row.created_at,
            updated_at: row.updated_at,
          },
        ],
        rowCount: 1,
      };
    }

    if (s.includes("from public.reports")) {
      const [org_id, report_id] = params;
      const row = this.reports.find(
        (r) => r.org_id === org_id && r.report_id === report_id
      );
      if (!row) return { rows: [], rowCount: 0 };
      if (s.includes("select status, summary")) {
        return { rows: [{ status: row.status, summary: row.summary }], rowCount: 1 };
      }
      if (s.includes("select status, started_by, refusal_reason, error")) {
        return {
          rows: [
            {
              status: row.status,
              started_by: row.started_by,
              refusal_reason: row.refusal_reason,
              error: row.error,
            },
          ],
          rowCount: 1,
        };
      }
      return {
        rows: [
          {
            report_id: row.report_id,
            started_by: row.started_by,
            year: row.year,
            status: row.status,
            current_step: row.current_step,
            summary: row.summary,
            error: row.error,
            refusal_reason: row.refusal_reason,
            approved_by: row.approved_by,
            approved_at: row.approved_at,
            published_at: row.published_at,
            created_at: row.created_at,
            updated_at: row.updated_at,
          },
        ],
        rowCount: 1,
      };
    }

    if (s.includes("select count(distinct o.order_id)::int as order_count")) {
      const [orgId, startDate, endExclusive] = params;
      const orderIds = new Set(
        this.orderLines
          .filter(
            (r) =>
              r.org_id === orgId &&
              r.order_date >= startDate &&
              r.order_date < endExclusive
          )
          .map((r) => r.order_id)
      );
      return { rows: [{ order_count: orderIds.size }], rowCount: 1 };
    }

    if (s.includes("from public.order_items oi")) {
      const [orgId, startDate, endExclusive, limit, cDate, cOrderId, cProductId] = params;
      let rows = this.orderLines.filter(
        (r) =>
          r.org_id === orgId &&
          r.order_date >= startDate &&
          r.order_date < endExclusive
      );
      if (params.length >= 7) {
        rows = rows.filter((r) => {
          if (r.order_date !== cDate) return r.order_date > cDate;
          if (r.order_id !== cOrderId) return r.order_id > cOrderId;
          return compareIds(r.product_id, cProductId) > 0;
        });
      }
      rows.sort(
        (a, b) =>
          a.order_date.localeCompare(b.order_date) ||
          a.order_id.localeCompare(b.order_id) ||
          compareIds(a.product_id, b.product_id)
      );
      rows = rows.slice(0, Number(limit));
      return {
        rows: rows.map((r) => ({
          order_date: r.order_date,
          order_id: r.order_id,
          customer_id: r.customer_id,
          customer_name: r.customer_name,
          product_id: r.product_id,
          product_name: r.product_name,
          quantity: r.quantity,
          line_total: (r.quantity * Number(r.unit_price)).toFixed(2),
        })),
        rowCount: rows.length,
      };
    }

    throw new Error(`FakeSalesReportDb does not understand query: ${s}`);
  }
}

export interface FakeWorkflowEvent {
  id: string;
  type: string;
  payload: any;
}

export class FakeSalesWorkflow {
  created: Array<{ id: string; params: any }> = [];
  events: FakeWorkflowEvent[] = [];
  terminated: string[] = [];
  failCreate: Error | null = null;
  failSendEvent: Error | null = null;

  async create(options: { id: string; params: any }) {
    if (this.failCreate) throw this.failCreate;
    this.created.push(options);
    return { id: options.id };
  }

  async get(id: string) {
    const workflow = this;
    return {
      id,
      async sendEvent(event: { type: string; payload: any }) {
        if (workflow.failSendEvent) throw workflow.failSendEvent;
        workflow.events.push({ id, ...event });
      },
      async terminate() {
        workflow.terminated.push(id);
      },
      async status() {
        return { status: "running" };
      },
    };
  }
}

export interface Member {
  orgId: string;
  role: string;
}

export function makeMembers(): Map<string, Member | null> {
  return new Map<string, Member | null>([
    ["user-1", { orgId: "org-1", role: "member" }],
    ["user-admin", { orgId: "org-1", role: "admin" }],
    ["user-2", { orgId: "org-1", role: "member" }],
    ["user-3", { orgId: "org-2", role: "admin" }],
  ]);
}

export function makeTaskDeps(
  db: FakeSalesReportDb,
  members: Map<string, Member | null>,
  now: () => number = () => Date.UTC(2026, 0, 2)
) {
  return {
    runInTenant: async (_ctx: any, fn: (client: any) => Promise<any>) => fn(db.client),
    resolveTenant: async (_env: any, userId: string, requestId: string) => {
      const member = members.get(userId);
      if (!member) return null;
      return {
        orgId: member.orgId,
        userId,
        role: member.role,
        tier: "shared" as const,
        requestId,
      };
    },
    now,
  };
}

export function makeWorkflowDeps(
  db: FakeSalesReportDb,
  members: Map<string, Member | null>,
  overrides: Partial<SalesReportDeps> = {}
): SalesReportDeps {
  return {
    pageSize: 3,
    runInTenant: async (_ctx, fn) => fn(db.client),
    resolveTenant: async (_env, userId, requestId) => {
      const member = members.get(userId);
      if (!member) return null;
      return {
        orgId: member.orgId,
        userId,
        role: member.role,
        tier: "shared",
        requestId,
      };
    },
    getTier: async () => "shared",
    ...overrides,
  };
}

export class FakeStep {
  stepNames: string[] = [];
  attempts = new Map<string, number>();
  saved = new Map<string, any>();
  beforeAttempt: ((name: string, attempt: number) => void | Promise<void>) | null = null;
  waitForEventImpl: (
    name: string,
    options: { type: string; timeout?: string }
  ) => Promise<{ type: string; payload: any; timestamp: Date }> = async () => {
    throw new Error("waitForEvent not configured");
  };

  async do(nameOrConfig: any, configOrCb: any, maybeCb?: any): Promise<any> {
    const name = String(nameOrConfig);
    const config = typeof configOrCb === "function" ? undefined : configOrCb;
    const callback = typeof configOrCb === "function" ? configOrCb : maybeCb;
    this.stepNames.push(name);
    if (this.saved.has(name)) return this.saved.get(name);
    const retries = config?.retries?.limit ?? 0;
    let attempt = 0;
    for (;;) {
      attempt++;
      this.attempts.set(name, (this.attempts.get(name) ?? 0) + 1);
      if (this.beforeAttempt) await this.beforeAttempt(name, attempt);
      try {
        const result = await callback({
          step: { name, count: 1 },
          attempt,
          config: config ?? {},
        });
        this.saved.set(name, result);
        return result;
      } catch (err) {
        if (attempt > retries) throw err;
      }
    }
  }

  async waitForEvent(name: string, options: { type: string; timeout?: string }): Promise<any> {
    this.stepNames.push(name);
    return await this.waitForEventImpl(name, options);
  }

  async sleep(): Promise<void> {}
  async sleepUntil(): Promise<void> {}
}
