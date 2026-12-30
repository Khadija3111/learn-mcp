import { describe, it, expect, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  executeSalesReport,
  type SalesReportDeps,
} from "../src/sales-report-workflow";
import {
  SALES_REPORT_APPROVAL_EVENT,
  SALES_REPORT_APPROVAL_TIMEOUT,
  formatReportStatusText,
  runApproveReport,
  runGetReportStatus,
  runStartSalesReport,
  type ApprovalEventPayload,
  type ReportStatus,
  type SalesReportEnv,
  type SalesReportParams,
  type SalesReportSummary,
} from "../src/sales-reports";
import { TenantRouter } from "../src/tenant-router";

/**
 * Unit tests for the durable sales report Workflow and its three tools.
 * Postgres is an in-memory fake for the exact parameterized queries used by
 * the implementation; D1 membership checks are replaced through deps.
 */

type Row = Record<string, any>;

interface SeedOrderLine {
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

class FakeDb {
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
      const status: ReportStatus = isQueued ? "queued" : isAwaiting ? "awaiting_approval" : "running";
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
      const [org_id, task_id, started_by, year, months, status_message, ttl_ms, poll_interval_ms] =
        params;
      this.tasks.push({
        org_id,
        task_id,
        started_by,
        year: Number(year),
        months: Number(months),
        status: "working",
        status_message,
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
      if (!row || TERMINAL_TASKS.has(row.status)) return { rows: [], rowCount: 0 };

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
      if (s.includes("status_message = $3, input_responses = $4::jsonb")) {
        row.status = "working";
        row.status_message = params[2];
        row.input_responses = JSON.parse(String(params[3]));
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

    if (s.includes("from public.order_items oi")) {
      const [orgId, yearStart, yearEnd, limit, cDate, cOrderId, cProductId] = params;
      let rows = this.orderLines.filter(
        (r) =>
          r.org_id === orgId &&
          r.order_date >= yearStart &&
          r.order_date < yearEnd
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

    throw new Error(`FakeDb does not understand query: ${s}`);
  }
}

function compareIds(a: string, b: string): number {
  try {
    const ai = BigInt(a);
    const bi = BigInt(b);
    return ai < bi ? -1 : ai > bi ? 1 : 0;
  } catch {
    return a.localeCompare(b);
  }
}

interface Member {
  orgId: string;
  role: string;
}

function makeMembers(): Map<string, Member | null> {
  return new Map<string, Member | null>([
    ["user_starter", { orgId: "org_acme", role: "member" }],
    ["user_admin", { orgId: "org_acme", role: "admin" }],
    ["user_other_admin", { orgId: "org_globex", role: "admin" }],
  ]);
}

function makeDeps(
  db: FakeDb,
  members: Map<string, Member | null>,
  overrides: Partial<SalesReportDeps> & {
    beforeResolve?: (userId: string, requestId: string) => void | Promise<void>;
  } = {}
): SalesReportDeps {
  const { beforeResolve, ...rest } = overrides;
  return {
    pageSize: 3,
    runInTenant: async (_ctx, fn) => fn(db.client),
    resolveTenant: async (_env, userId, requestId) => {
      if (beforeResolve) await beforeResolve(userId, requestId);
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
    ...rest,
  };
}

class FakeStep {
  stepNames: string[] = [];
  attempts = new Map<string, number>();
  saved = new Map<string, any>();
  beforeAttempt: ((name: string, attempt: number) => void | Promise<void>) | null = null;
  waitForEventImpl: (
    name: string,
    options: { type: string; timeout?: string }
  ) => Promise<{ type: string; payload: ApprovalEventPayload; timestamp: Date }> = async () => {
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

  async waitForEvent(
    name: string,
    options: { type: string; timeout?: string }
  ): Promise<any> {
    this.stepNames.push(name);
    return await this.waitForEventImpl(name, options);
  }

  async sleep(): Promise<void> {}
  async sleepUntil(): Promise<void> {}
}

function seedAcmeOrders(db: FakeDb) {
  const add = (
    order_id: string,
    order_date: string,
    customer_id: string,
    customer_name: string,
    product_id: string,
    product_name: string,
    quantity: number,
    unit_price: string,
    org_id = "org_acme"
  ) => {
    db.orderLines.push({
      org_id,
      order_id,
      order_date,
      customer_id,
      customer_name,
      product_id,
      product_name,
      quantity,
      unit_price,
    });
  };
  add("O1", "2024-01-15", "101", "Alice", "42", "Widget", 2, "10.00");
  add("O1", "2024-01-15", "101", "Alice", "43", "Gadget", 1, "5.00");
  add("O2", "2024-02-03", "102", "Bob", "42", "Widget", 3, "10.00");
  add("O3", "2024-02-20", "102", "Bob", "43", "Gadget", 2, "5.00");
  // Out-of-year and other-company rows must never be included.
  add("O4", "2023-12-31", "101", "Alice", "42", "Widget", 100, "10.00");
  add("O5", "2024-03-01", "101", "Alice", "42", "Widget", 1, "10.00");
  add("O6", "2024-01-15", "201", "Zed", "99", "Other", 100, "1.00", "org_globex");
  db.orderLines = db.orderLines.filter(
    (r) => !(r.org_id === "org_acme" && r.order_id === "O5")
  );
}

const baseParams: SalesReportParams = {
  orgId: "org_acme",
  userId: "user_starter",
  requestId: "req-1",
  reportId: "rep-1",
  year: 2024,
};

function approvalPayload(overrides: Partial<ApprovalEventPayload> = {}): ApprovalEventPayload {
  return {
    approverUserId: "user_admin",
    orgId: "org_acme",
    reportId: "rep-1",
    ...overrides,
  };
}

function makeRouter() {
  return new TenantRouter({
    HYPERDRIVE: { connectionString: "postgres://placeholder/placeholder" },
    HYPERDRIVE_ENTERPRISE: { connectionString: "postgres://placeholder/placeholder" },
  } as any);
}

function makeEnv(overrides: Record<string, any> = {}): SalesReportEnv {
  return {
    DB: {},
    HYPERDRIVE: { connectionString: "postgres://placeholder/placeholder" },
    HYPERDRIVE_ENTERPRISE: { connectionString: "postgres://placeholder/placeholder" },
    ...overrides,
  } as SalesReportEnv;
}

const starterCtx = {
  orgId: "org_acme",
  userId: "user_starter",
  role: "member",
  tier: "shared" as const,
  requestId: "req-1",
};
const adminCtx = {
  orgId: "org_acme",
  userId: "user_admin",
  role: "admin",
  tier: "shared" as const,
  requestId: "req-1",
};
const otherOrgAdminCtx = {
  orgId: "org_globex",
  userId: "user_other_admin",
  role: "admin",
  tier: "shared" as const,
  requestId: "req-2",
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("generate_sales_report Workflow", () => {
  it("reads orders in pages, computes month/product/customer totals, saves, waits and publishes", async () => {
    const db = new FakeDb();
    seedAcmeOrders(db);
    const members = makeMembers();
    const deps = makeDeps(db, members);
    const step = new FakeStep();
    step.waitForEventImpl = async (_name, options) => {
      expect(options.type).toBe(SALES_REPORT_APPROVAL_EVENT);
      expect(options.timeout).toBe(SALES_REPORT_APPROVAL_TIMEOUT);
      return {
        type: SALES_REPORT_APPROVAL_EVENT,
        payload: approvalPayload(),
        timestamp: new Date(),
      };
    };

    const outcome = await executeSalesReport(baseParams, step as any, makeEnv(), deps);

    expect(outcome.status).toBe("published");
    if (outcome.status !== "published") return;
    const summary = outcome.summary as SalesReportSummary;
    expect(summary.totalRevenue).toBe(65);
    expect(summary.totalUnits).toBe(8);
    expect(summary.monthly.find((m) => m.month === "2024-01")).toEqual({
      month: "2024-01",
      revenue: 25,
      units: 3,
    });
    expect(summary.monthly.find((m) => m.month === "2024-02")).toEqual({
      month: "2024-02",
      revenue: 40,
      units: 5,
    });
    expect(summary.monthly).toHaveLength(12);
    expect(summary.products.slice(0, 2)).toEqual([
      { productId: "42", name: "Widget", revenue: 50, units: 5 },
      { productId: "43", name: "Gadget", revenue: 15, units: 3 },
    ]);
    expect(summary.customers.slice(0, 2)).toEqual([
      { customerId: "102", name: "Bob", revenue: 40, units: 5 },
      { customerId: "101", name: "Alice", revenue: 25, units: 3 },
    ]);

    // pageSize 3 with 4 matching rows -> two pages, cursor advances.
    expect(step.stepNames).toContain("read_orders_page_1");
    expect(step.stepNames).toContain("read_orders_page_2");
    expect(step.stepNames).not.toContain("read_orders_page_3");
    expect(step.attempts.get("read_orders_page_1")).toBe(1);
    expect(step.attempts.get("read_orders_page_2")).toBe(1);
    expect(step.stepNames).toEqual(
      expect.arrayContaining([
        "initialize_report",
        "compute_month_totals",
        "compute_product_totals",
        "compute_customer_totals",
        "save_report",
        "wait_for_approval",
        "verify_approval_authority",
        "publish_report",
      ])
    );

    const report = db.reports[0];
    expect(report).toMatchObject({
      org_id: "org_acme",
      report_id: "rep-1",
      started_by: "user_starter",
      year: 2024,
      status: "published",
      current_step: "published",
      approved_by: "user_admin",
      refusal_reason: null,
      error: null,
    });
    expect(report.published_at).toBeTruthy();
    expect(report.summary.totalRevenue).toBe(65);
  });

  it("retries temporary database and D1 errors instead of marking the report refused", async () => {
    const db = new FakeDb();
    seedAcmeOrders(db);
    const members = makeMembers();

    let dbFailures = 0;
    db.beforeQuery = (sql) => {
      if (sql.toLowerCase().includes("from public.order_items oi") && dbFailures === 0) {
        dbFailures++;
        const err = new Error("temporary database failure") as Error & { code?: string };
        err.code = "08006";
        throw err;
      }
    };
    let d1Calls = 0;
    const deps = makeDeps(db, members, {
      beforeResolve: () => {
        d1Calls++;
        if (d1Calls === 2) {
          const err = new Error("temporary D1 failure");
          throw err;
        }
      },
    });
    const step = new FakeStep();
    step.waitForEventImpl = async () => ({
      type: SALES_REPORT_APPROVAL_EVENT,
      payload: approvalPayload(),
      timestamp: new Date(),
    });

    const outcome = await executeSalesReport(baseParams, step as any, makeEnv(), deps);

    expect(outcome.status).toBe("published");
    // First attempt hits a transient Postgres error, second a transient D1
    // error, third succeeds.
    expect(dbFailures).toBe(1);
    expect(d1Calls).toBeGreaterThanOrEqual(2);
    expect(step.attempts.get("read_orders_page_1")).toBe(3);
    expect(db.reports[0].status).toBe("published");
    expect(db.reports[0].refusal_reason).toBeNull();
    expect(step.stepNames).not.toContain("mark_report_terminal");
  });

  it("retries a transient D1 error during the publish re-check and still publishes", async () => {
    const db = new FakeDb();
    seedAcmeOrders(db);
    const members = makeMembers();
    let publishRechecks = 0;
    const deps = makeDeps(db, members, {
      beforeResolve: (userId) => {
        if (userId === "user_admin") {
          publishRechecks++;
          // First admin lookup is verify_approval_authority; the second is the
          // fresh re-check inside publish_report. Fail only that second lookup.
          if (publishRechecks === 2) {
            throw new Error("temporary D1 failure during publish");
          }
        }
      },
    });
    const step = new FakeStep();
    step.waitForEventImpl = async () => ({
      type: SALES_REPORT_APPROVAL_EVENT,
      payload: approvalPayload(),
      timestamp: new Date(),
    });

    const outcome = await executeSalesReport(baseParams, step as any, makeEnv(), deps);
    expect(outcome.status).toBe("published");
    expect(step.attempts.get("verify_approval_authority")).toBe(1);
    expect(step.attempts.get("publish_report")).toBe(2);
    expect(db.reports[0].status).toBe("published");
    expect(db.reports[0].refusal_reason).toBeNull();
  });

  it("retries a step until it finally fails, then marks the report failed with the reason", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = new FakeDb();
    seedAcmeOrders(db);
    const members = makeMembers();
    let failures = 0;
    db.beforeQuery = (sql) => {
      if (sql.toLowerCase().includes("from public.order_items oi")) {
        failures++;
        const err = new Error("database still unavailable") as Error & { code?: string };
        err.code = "08006";
        throw err;
      }
    };
    const step = new FakeStep();
    step.waitForEventImpl = async () => ({
      type: SALES_REPORT_APPROVAL_EVENT,
      payload: approvalPayload(),
      timestamp: new Date(),
    });

    await expect(
      executeSalesReport(baseParams, step as any, makeEnv(), makeDeps(db, members))
    ).rejects.toThrow("database still unavailable");

    expect(failures).toBe(6); // initial attempt + 5 retries
    expect(step.attempts.get("read_orders_page_1")).toBe(6);
    expect(step.stepNames).toContain("mark_report_failed");
    expect(db.reports[0]).toMatchObject({
      status: "failed",
      current_step: "failed",
      error: "database still unavailable",
      refusal_reason: null,
    });
    expect(db.reports[0].status).not.toBe("refused");
    expect(errorSpy).toHaveBeenCalled();
  });

  it("demoting the approver between approval and publish makes publish_report refuse the run", async () => {
    const db = new FakeDb();
    seedAcmeOrders(db);
    const members = makeMembers();
    const step = new FakeStep();
    step.waitForEventImpl = async () => ({
      type: SALES_REPORT_APPROVAL_EVENT,
      payload: approvalPayload(),
      timestamp: new Date(),
    });
    // Approval event has been received. Demote the approver before publish_report runs.
    step.beforeAttempt = (name) => {
      if (name === "publish_report") {
        members.set("user_admin", { orgId: "org_acme", role: "member" });
      }
    };

    const outcome = await executeSalesReport(
      baseParams,
      step as any,
      makeEnv(),
      makeDeps(db, members)
    );

    expect(outcome.status).toBe("refused");
    if (outcome.status !== "refused") return;
    expect(outcome.reason).toMatch(/approver is no longer an admin/i);
    expect(step.attempts.get("publish_report")).toBe(1);
    expect(db.reports[0]).toMatchObject({
      status: "refused",
      current_step: "refused",
      approved_by: null,
      published_at: null,
    });
    expect(db.reports[0].refusal_reason).toMatch(/approver is no longer an admin/i);
    expect(db.queries.some((q) => q.toLowerCase().includes("set status = 'published'"))).toBe(false);
  });

  it("removing the starter between approval and publish also refuses inside publish_report", async () => {
    const db = new FakeDb();
    seedAcmeOrders(db);
    const members = makeMembers();
    const step = new FakeStep();
    step.waitForEventImpl = async () => ({
      type: SALES_REPORT_APPROVAL_EVENT,
      payload: approvalPayload(),
      timestamp: new Date(),
    });
    step.beforeAttempt = (name) => {
      if (name === "publish_report") {
        members.set("user_starter", null);
      }
    };

    const outcome = await executeSalesReport(
      baseParams,
      step as any,
      makeEnv(),
      makeDeps(db, members)
    );

    expect(outcome.status).toBe("refused");
    if (outcome.status !== "refused") return;
    expect(outcome.reason).toMatch(/starter is no longer a member/i);
    expect(db.reports[0].status).toBe("refused");
    expect(db.reports[0].published_at).toBeNull();
  });

  it("expires a waiting report when the approval event times out", async () => {
    const db = new FakeDb();
    seedAcmeOrders(db);
    const members = makeMembers();
    const step = new FakeStep();
    step.waitForEventImpl = async () => {
      throw new Error("waitForEvent timed out");
    };

    const outcome = await executeSalesReport(
      baseParams,
      step as any,
      makeEnv(),
      makeDeps(db, members)
    );

    expect(outcome.status).toBe("expired");
    if (outcome.status !== "expired") return;
    expect(outcome.reason).toMatch(/not received within 7 days/i);
    expect(db.reports[0]).toMatchObject({
      status: "expired",
      refusal_reason: expect.stringMatching(/not received within 7 days/i),
      published_at: null,
    });
    expect(step.stepNames).not.toContain("publish_report");
  });

  it("refuses an approval event for a different report or company", async () => {
    const db = new FakeDb();
    seedAcmeOrders(db);
    const members = makeMembers();
    const step = new FakeStep();
    step.waitForEventImpl = async () => ({
      type: SALES_REPORT_APPROVAL_EVENT,
      payload: approvalPayload({ reportId: "rep-other" }),
      timestamp: new Date(),
    });

    const outcome = await executeSalesReport(
      baseParams,
      step as any,
      makeEnv(),
      makeDeps(db, members)
    );

    expect(outcome.status).toBe("refused");
    if (outcome.status !== "refused") return;
    expect(outcome.reason).toMatch(/did not match this report/i);
    expect(db.reports[0].status).toBe("refused");
    expect(db.reports[0].published_at).toBeNull();
  });

  it("refuses the run if the starter has lost membership before saving", async () => {
    const db = new FakeDb();
    seedAcmeOrders(db);
    const members = makeMembers();
    const step = new FakeStep();
    step.beforeAttempt = (name) => {
      if (name === "save_report") members.set("user_starter", null);
    };

    const outcome = await executeSalesReport(
      baseParams,
      step as any,
      makeEnv(),
      makeDeps(db, members)
    );

    expect(outcome.status).toBe("refused");
    if (outcome.status !== "refused") return;
    expect(outcome.reason).toMatch(/no longer a member/i);
    expect(db.reports[0].status).toBe("refused");
    expect(db.reports[0].published_at).toBeNull();
  });
});

describe("sales report tools", () => {
  it("start_sales_report creates a queued report row and returns its run ID immediately with the tenant envelope as params", async () => {
    const db = new FakeDb();
    const created: any[] = [];
    const env = makeEnv({
      REPORTS_WORKFLOW: {
        create: async (options: any) => {
          created.push(options);
          return { id: options.id };
        },
      },
    });
    const router = makeRouter();
    const result = await runStartSalesReport(env, starterCtx, router, 2024, {
      runInTenant: async (_ctx, fn) => fn(db.client),
    });

    expect(result.isError).toBeFalsy();
    const runId = result.structuredContent?.runId;
    expect(runId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.structuredContent).toEqual({
      runId,
      reportId: runId,
      status: "queued",
      year: 2024,
    });
    expect(result.content[0].text).toContain(runId);
    expect(created).toHaveLength(1);
    expect(created[0].id).toBe(runId);
    expect(created[0].params).toEqual({
      orgId: "org_acme",
      userId: "user_starter",
      requestId: "req-1",
      reportId: runId,
      year: 2024,
    });
    expect(db.reports[0]).toMatchObject({
      org_id: "org_acme",
      report_id: runId,
      started_by: "user_starter",
      year: 2024,
      status: "queued",
    });
  });

  it("start_sales_report marks the report failed when the Workflow cannot be created", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = new FakeDb();
    const env = makeEnv({
      REPORTS_WORKFLOW: {
        create: async () => {
          throw new Error("workflow create failed");
        },
      },
    });
    const result = await runStartSalesReport(env, starterCtx, makeRouter(), 2024, {
      runInTenant: async (_ctx, fn) => fn(db.client),
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/could not start report/i);
    expect(db.reports[0].status).toBe("failed");
    expect(db.reports[0].error).toMatch(/could not be started/i);
    expect(errorSpy).toHaveBeenCalled();
  });

  it("get_report_status returns the current step, workflow status, errors and a short summary, scoped to the company", async () => {
    const db = new FakeDb();
    const summary: SalesReportSummary = {
      reportId: "rep-1",
      year: 2024,
      currency: "USD",
      totalRevenue: 65,
      totalUnits: 8,
      monthly: [{ month: "2024-01", revenue: 65, units: 8 }],
      products: [
        { productId: "42", name: "Widget", revenue: 50, units: 5 },
        { productId: "43", name: "Gadget", revenue: 15, units: 3 },
      ],
      customers: [
        { customerId: "102", name: "Bob", revenue: 40, units: 5 },
        { customerId: "101", name: "Alice", revenue: 25, units: 3 },
      ],
    };
    db.reports.push({
      org_id: "org_acme",
      report_id: "rep-1",
      started_by: "user_starter",
      year: 2024,
      status: "published",
      current_step: "published",
      summary,
      error: null,
      refusal_reason: null,
      approved_by: "user_admin",
      approved_at: "2026-01-02T00:00:00.000Z",
      published_at: "2026-01-02T00:00:00.000Z",
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-02T00:00:00.000Z",
    });
    const env = makeEnv({
      REPORTS_WORKFLOW: {
        get: async () => ({
          status: async () => ({ status: "complete", output: { ok: true } }),
        }),
      },
    });

    const result = await runGetReportStatus(env, starterCtx, makeRouter(), "rep-1", {
      runInTenant: async (_ctx, fn) => fn(db.client),
    });
    expect(result.found).toBe(true);
    if (!result.found) return;
    expect(result.report).toMatchObject({
      runId: "rep-1",
      reportId: "rep-1",
      year: 2024,
      status: "published",
      currentStep: "published",
      workflowStatus: "complete",
      approvedBy: "user_admin",
      finished: true,
      error: null,
      reason: null,
    });
    expect(result.report.summary).toEqual({
      reportId: "rep-1",
      year: 2024,
      currency: "USD",
      totalRevenue: 65,
      totalUnits: 8,
      monthly: [{ month: "2024-01", revenue: 65, units: 8 }],
      topProducts: summary.products,
      topCustomers: summary.customers,
      productCount: 2,
      customerCount: 2,
    });
    const text = formatReportStatusText(result.report);
    expect(text).toContain("finished (status: published)");
    expect(text).toContain("Current step: published");
    expect(text).toContain("revenue 65 USD");
    expect(text).toContain("Top products: Widget (50 USD, 5 units)");

    // Another company cannot read the run.
    const foreign = await runGetReportStatus(
      env,
      { ...otherOrgAdminCtx, userId: "user_starter" },
      makeRouter(),
      "rep-1",
      { runInTenant: async (_ctx, fn) => fn(db.client) }
    );
    expect(foreign).toEqual({ found: false, error: "Report not found." });
  });

  it("approve_report is admin-only, refuses other companies and non-waiting reports, and sends the approval event", async () => {
    const db = new FakeDb();
    db.reports.push({
      org_id: "org_acme",
      report_id: "rep-1",
      started_by: "user_starter",
      year: 2024,
      status: "awaiting_approval",
      current_step: "awaiting_approval",
      summary: null,
      error: null,
      refusal_reason: null,
      approved_by: null,
      approved_at: null,
      published_at: null,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    });
    const sent: any[] = [];
    const env = makeEnv({
      REPORTS_WORKFLOW: {
        get: async (id: string) => ({
          id,
          sendEvent: async (event: any) => {
            sent.push(event);
          },
        }),
      },
    });
    const router = makeRouter();
    const runOpts = { runInTenant: async (_ctx: any, fn: any) => fn(db.client) };

    const forbidden = await runApproveReport(
      env,
      starterCtx,
      router,
      "rep-1",
      runOpts
    );
    expect(forbidden.ok).toBe(false);
    expect(forbidden.error).toMatch(/forbidden/i);
    expect(sent).toHaveLength(0);

    const otherCompany = await runApproveReport(
      env,
      otherOrgAdminCtx,
      router,
      "rep-1",
      runOpts
    );
    expect(otherCompany.ok).toBe(false);
    expect(otherCompany.error).toBe("Report not found.");
    expect(sent).toHaveLength(0);

    const approved = await runApproveReport(env, adminCtx, router, "rep-1", runOpts);
    expect(approved.ok).toBe(true);
    expect(sent).toEqual([
      {
        type: SALES_REPORT_APPROVAL_EVENT,
        payload: {
          approverUserId: "user_admin",
          orgId: "org_acme",
          reportId: "rep-1",
        },
      },
    ]);
    expect(db.reports[0].status).toBe("awaiting_approval");

    db.reports[0].status = "published";
    const already = await runApproveReport(env, adminCtx, router, "rep-1", runOpts);
    expect(already).toMatchObject({ ok: true, alreadyPublished: true });
    expect(sent).toHaveLength(1);

    db.reports[0].status = "running";
    const tooEarly = await runApproveReport(env, adminCtx, router, "rep-1", runOpts);
    expect(tooEarly.ok).toBe(false);
    expect(tooEarly.error).toMatch(/not awaiting approval/i);
    expect(sent).toHaveLength(1);
  });
});

describe("step-13 Workflow configuration", () => {
  it("binds REPORTS_WORKFLOW to GenerateSalesReportWorkflow in wrangler.jsonc", () => {
    const root = process.cwd();
    const wrangler = readFileSync(path.join(root, "wrangler.jsonc"), "utf8");
    const index = readFileSync(path.join(root, "src", "index.ts"), "utf8");
    expect(wrangler).toContain('"binding": "REPORTS_WORKFLOW"');
    expect(wrangler).toContain('"name": "generate-sales-report-14"');
    expect(wrangler).toContain('"class_name": "GenerateSalesReportWorkflow"');
    expect(index).toContain('export { GenerateSalesReportWorkflow } from "./sales-report-workflow"');
    expect(index).toContain('server.registerTool("start_sales_report"');
    expect(index).toContain('server.registerTool( "get_report_status"');
    expect(index).toContain('server.registerTool( "approve_report"');
  });
});
