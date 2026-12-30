import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { createServer, handleRequest } from "../src/index";
import { TenantRouter } from "../src/tenant-router";
import { connectModern } from "./helpers/modern-mcp";
import { makeUserStateTestEnv } from "./helpers/fake-user-state";
import {
  MISSING_REQUIRED_CLIENT_CAPABILITY,
  TASKS_EXTENSION,
  TASK_TOOL_NAME,
  clientDeclaresTasks,
  clientSupportsElicitationForm,
} from "../src/tasks";
import {
  SALES_REPORT_APPROVAL_EVENT,
  SALES_REPORT_CONFIRMATION_EVENT,
  SALES_REPORT_CONFIRMATION_INPUT_KEY,
  SALES_REPORT_CONFIRMATION_TIMEOUT,
  SALES_REPORT_TASK_POLL_INTERVAL_MS,
  SALES_REPORT_TASK_TTL_MS,
  buildSalesReportSummary,
  mergeMonthlyTotals,
  resolveSalesReportRange,
  runStartSalesReport,
  shortReportSummary,
  type SalesReportSummary,
} from "../src/sales-reports";
import { executeSalesReport } from "../src/sales-report-workflow";
import {
  FakeSalesReportDb,
  FakeSalesWorkflow,
  FakeStep,
  makeMembers,
  makeTaskDeps,
  makeWorkflowDeps,
  type Member,
} from "./helpers/fake-sales-report-db";

const playbookStore = {
  async load() {
    return null;
  },
  async save() {
    throw new Error("playbook save is not used in tasks.test.ts");
  },
};

const AnyResult = z.object({}).passthrough();

const TASKS_CAPS = { extensions: { [TASKS_EXTENSION]: {} } };
const TASKS_ELICITATION_CAPS = {
  ...TASKS_CAPS,
  elicitation: { form: {} },
};

function requestMeta(capabilities: Record<string, unknown> = {}) {
  return {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "tasks-test-client", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": capabilities,
  };
}

const TASKS_META = requestMeta(TASKS_CAPS);
const TASKS_ELICITATION_META = requestMeta(TASKS_ELICITATION_CAPS);

function authFor(orgId: string, userId: string, role = "member") {
  return { userId, orgId, role, tier: "shared" as const };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function makeTestEnv(workflow?: FakeSalesWorkflow, overrides: Record<string, unknown> = {}) {
  return makeUserStateTestEnv({
    RATE_LIMIT_PER_MINUTE: "1000",
    ...(workflow ? { REPORTS_WORKFLOW: workflow } : {}),
    ...overrides,
  }).env;
}

function seedLongReportOrders(db: FakeSalesReportDb) {
  db.orderLines.push(
    {
      org_id: "org-1",
      order_date: "2023-06-30",
      order_id: "0999",
      customer_id: "1",
      customer_name: "Outside",
      product_id: "10",
      product_name: "Widget",
      quantity: 1,
      unit_price: "5.00",
    },
    {
      org_id: "org-1",
      order_date: "2024-02-10",
      order_id: "1001",
      customer_id: "1",
      customer_name: "Alice",
      product_id: "10",
      product_name: "Widget",
      quantity: 2,
      unit_price: "5.00",
    },
    {
      org_id: "org-1",
      order_date: "2024-03-15",
      order_id: "1002",
      customer_id: "2",
      customer_name: "Bob",
      product_id: "11",
      product_name: "Gadget",
      quantity: 1,
      unit_price: "10.00",
    }
  );
}

async function errorOf(promise: Promise<unknown>): Promise<any> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected the request to fail");
}

async function startTask(
  client: Client,
  args: Record<string, unknown> = {},
  meta: unknown = TASKS_META
): Promise<any> {
  return client.request(
    {
      method: "tools/call",
      params: { name: TASK_TOOL_NAME, arguments: args, _meta: meta },
    },
    AnyResult
  );
}

async function getTask(client: Client, taskId: unknown, meta: unknown = TASKS_META): Promise<any> {
  return client.request({ method: "tasks/get", params: { taskId, _meta: meta } }, AnyResult);
}

async function updateTask(
  client: Client,
  taskId: unknown,
  inputResponses: Record<string, unknown>,
  meta: unknown = TASKS_META
): Promise<any> {
  return client.request(
    {
      method: "tasks/update",
      params: { taskId, inputResponses, _meta: meta },
    },
    AnyResult
  );
}

async function cancelTask(client: Client, taskId: unknown, meta: unknown = TASKS_META): Promise<any> {
  return client.request({ method: "tasks/cancel", params: { taskId, _meta: meta } }, AnyResult);
}

interface LongWorkflowHandle {
  step: FakeStep;
  workflowPromise: Promise<any>;
  waitStarted: Promise<void>;
  resolveConfirmation: (event: { type: string; payload: any; timestamp: Date }) => void;
  rejectConfirmation: (error: Error) => void;
}

function runLongWorkflow(
  env: any,
  db: FakeSalesReportDb,
  members: Map<string, Member | null>,
  params: any,
  onApproval?: () => Promise<{ type: string; payload: any; timestamp: Date }>
): LongWorkflowHandle {
  let markStarted!: () => void;
  const waitStarted = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  let resolveConfirmation!: (event: { type: string; payload: any; timestamp: Date }) => void;
  let rejectConfirmation!: (error: Error) => void;
  const confirmationPromise = new Promise<{ type: string; payload: any; timestamp: Date }>(
    (resolve, reject) => {
      resolveConfirmation = resolve;
      rejectConfirmation = reject;
    }
  );
  const step = new FakeStep();
  step.waitForEventImpl = async (_name, options) => {
    if (options.type === SALES_REPORT_CONFIRMATION_EVENT) {
      markStarted();
      return await confirmationPromise;
    }
    if (options.type === SALES_REPORT_APPROVAL_EVENT) {
      if (onApproval) return await onApproval();
      throw new Error("approval wait timed out");
    }
    throw new Error(`Unexpected waitForEvent type: ${options.type}`);
  };
  const workflowPromise = executeSalesReport(
    params,
    step as any,
    env,
    makeWorkflowDeps(db, members)
  );
  return {
    step,
    workflowPromise,
    waitStarted,
    resolveConfirmation,
    rejectConfirmation,
  };
}

describe("sales report range semantics", () => {
  it("defines months as calendar months ending December 31 of year", () => {
    expect(resolveSalesReportRange(2024, 12)).toEqual({
      year: 2024,
      months: 12,
      startDate: "2024-01-01",
      endDate: "2024-12-31",
      endExclusive: "2025-01-01",
      startYear: 2024,
      startMonth: 1,
    });
    expect(resolveSalesReportRange(2024, 18)).toEqual({
      year: 2024,
      months: 18,
      startDate: "2023-07-01",
      endDate: "2024-12-31",
      endExclusive: "2025-01-01",
      startYear: 2023,
      startMonth: 7,
    });
    expect(resolveSalesReportRange(2024, 1)).toEqual({
      year: 2024,
      months: 1,
      startDate: "2024-12-01",
      endDate: "2024-12-31",
      endExclusive: "2025-01-01",
      startYear: 2024,
      startMonth: 12,
    });
    expect(resolveSalesReportRange(2024).startDate).toBe("2024-01-01");
    expect(() => resolveSalesReportRange(1999, 12)).toThrow(/between 2000 and 2100/);
    expect(() => resolveSalesReportRange(2024, 0)).toThrow(/between 1 and 60/);
    expect(() => resolveSalesReportRange(2024, 61)).toThrow(/between 1 and 60/);
  });

  it("keeps year-only summaries byte-for-byte shaped as before and adds range fields for other month counts", () => {
    const partials = [
      {
        months: {
          "2023-08": { revenueCents: 500, units: 1 },
          "2024-01": { revenueCents: 1000, units: 2 },
        },
        products: {},
        customers: {},
      },
    ];
    const monthly12 = mergeMonthlyTotals(partials, 2024);
    const summary12 = buildSalesReportSummary(
      { reportId: "rep-1", year: 2024, months: 12 },
      monthly12,
      [],
      []
    );
    expect(summary12).not.toHaveProperty("months");
    expect(summary12).not.toHaveProperty("startDate");
    expect(summary12).not.toHaveProperty("endDate");
    expect(summary12.monthly).toHaveLength(12);
    expect(summary12.monthly[0]).toEqual({ month: "2024-01", revenue: 10, units: 2 });
    expect(summary12.totalRevenue).toBe(10);
    expect(shortReportSummary(summary12)).not.toHaveProperty("months");

    const yearOnly = buildSalesReportSummary({ reportId: "rep-1", year: 2024 }, monthly12, [], []);
    expect(yearOnly).toEqual(summary12);

    const monthly18 = mergeMonthlyTotals(partials, 2024, 18);
    expect(monthly18.monthly).toHaveLength(18);
    expect(monthly18.monthly[0].month).toBe("2023-07");
    expect(monthly18.monthly[1]).toEqual({ month: "2023-08", revenueCents: 500, units: 1 });
    const summary18 = buildSalesReportSummary(
      { reportId: "rep-1", year: 2024, months: 18 },
      monthly18,
      [],
      []
    );
    expect(summary18).toMatchObject({
      months: 18,
      startDate: "2023-07-01",
      endDate: "2024-12-31",
    });
    expect(shortReportSummary(summary18)).toMatchObject({
      months: 18,
      startDate: "2023-07-01",
      endDate: "2024-12-31",
    });
  });

  it("fallback start_sales_report refuses reports longer than 12 months", async () => {
    const db = new FakeSalesReportDb();
    const workflow = new FakeSalesWorkflow();
    const env = makeTestEnv(workflow);
    const result = await runStartSalesReport(
      env,
      { orgId: "org-1", userId: "user-1", role: "member", tier: "shared", requestId: "req-1" },
      new TenantRouter(env),
      { year: 2024, months: 18 },
      { runInTenant: async (_ctx, fn) => fn(db.client) }
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/longer than 12 months/i);
    expect(result.content[0].text).toMatch(/cannot be skipped/i);
    expect(workflow.created).toHaveLength(0);
    expect(db.reports).toHaveLength(0);
    expect(db.tasks).toHaveLength(0);

    const db12 = new FakeSalesReportDb();
    const workflow12 = new FakeSalesWorkflow();
    const env12 = makeTestEnv(workflow12);
    const accepted = await runStartSalesReport(
      env12,
      { orgId: "org-1", userId: "user-1", role: "member", tier: "shared", requestId: "req-2" },
      new TenantRouter(env12),
      { year: 2024, months: 12 },
      { runInTenant: async (_ctx, fn) => fn(db12.client) }
    );
    expect(accepted.isError).not.toBe(true);
    expect(accepted.structuredContent).toMatchObject({ status: "queued", year: 2024 });
    expect(accepted.structuredContent).not.toHaveProperty("months");
    expect(workflow12.created).toHaveLength(1);
    expect(workflow12.created[0].params).not.toHaveProperty("months");
  });
});

describe("Workflow-backed Tasks extension", () => {
  const openCleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const close of openCleanups.splice(0).reverse()) await close();
  });

  async function connect(
    env: any,
    auth = authFor("org-1", "user-1"),
    taskDeps?: ReturnType<typeof makeTaskDeps>
  ) {
    const connection = await connectModern(
      () =>
        createServer(env, auth, new TenantRouter(env), "https://example.test", {
          playbookStore,
          tasks: taskDeps,
        }),
      {
        name: "tasks-test-client",
        version: "1.0.0",
        acceptResultTypes: [
          ["tools/call", "task"],
          ["tasks/get", "complete"],
          ["tasks/update", "complete"],
          ["tasks/cancel", "complete"],
        ],
      }
    );
    openCleanups.push(connection.close);
    return connection;
  }

  async function connectLegacy(env: any, taskDeps?: ReturnType<typeof makeTaskDeps>) {
    const server = await createServer(
      env,
      authFor("org-1", "user-1"),
      new TenantRouter(env),
      "https://example.test",
      { playbookStore, tasks: taskDeps }
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "tasks-legacy-client", version: "1.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    openCleanups.push(async () => {
      await client.close();
      await server.close();
    });
    return client;
  }

  it("returns a Workflow-backed task only to clients declaring the Tasks extension", async () => {
    const db = new FakeSalesReportDb();
    const workflow = new FakeSalesWorkflow();
    const members = makeMembers();
    const env = makeTestEnv(workflow);
    const taskDeps = makeTaskDeps(db, members);
    const { client } = await connect(env, authFor("org-1", "user-1"), taskDeps);

    const created = await startTask(client, {}, TASKS_META);
    expect(created.resultType).toBe("task");
    expect(created.status).toBe("working");
    expect(created.taskId).toMatch(UUID);
    expect(created.ttlMs).toBe(SALES_REPORT_TASK_TTL_MS);
    expect(created.ttlMs).toBeGreaterThan(60 * 60 * 1000);
    expect(created.ttlMs).toBeGreaterThan(7 * 24 * 60 * 60 * 1000);
    expect(created.pollIntervalMs).toBe(SALES_REPORT_TASK_POLL_INTERVAL_MS);
    expect(created.content).toEqual([]);

    expect(workflow.created).toHaveLength(1);
    expect(workflow.created[0].id).toBe(created.taskId);
    expect(workflow.created[0].params).toEqual({
      orgId: "org-1",
      userId: "user-1",
      requestId: expect.any(String),
      reportId: created.taskId,
      year: 2024,
    });
    expect(db.tasks).toHaveLength(1);
    expect(db.tasks[0]).toMatchObject({
      org_id: "org-1",
      task_id: created.taskId,
      started_by: "user-1",
      year: 2024,
      months: 12,
      status: "working",
      ttl_ms: SALES_REPORT_TASK_TTL_MS,
    });
    expect(db.reports[0]).toMatchObject({
      org_id: "org-1",
      report_id: created.taskId,
      started_by: "user-1",
      status: "queued",
    });

    // A 2026-07-28 request without the Tasks declaration gets an error, not a task.
    const bare = await startTask(client, {}, requestMeta({}));
    expect(bare.resultType).toBeUndefined();
    expect(bare.taskId).toBeUndefined();
    expect(bare.isError).toBe(true);
    expect(bare.content[0].text).toMatch(/start_sales_report/i);

    // Declaring a different extension does not opt into Tasks.
    const otherExtension = await startTask(
      client,
      {},
      requestMeta({ extensions: { "com.example/other": {} } })
    );
    expect(otherExtension.taskId).toBeUndefined();
    expect(otherExtension.isError).toBe(true);

    // An older client gets the same non-task error.
    const legacy = await connectLegacy(env, taskDeps);
    const legacyResult: any = await legacy.callTool({ name: TASK_TOOL_NAME, arguments: {} });
    expect(legacyResult.taskId).toBeUndefined();
    expect(legacyResult.isError).toBe(true);

    expect(workflow.created).toHaveLength(1);
    expect(db.tasks).toHaveLength(1);
    expect(db.reports).toHaveLength(1);
  });

  it("requires form elicitation capability before creating a task longer than 12 months", async () => {
    const db = new FakeSalesReportDb();
    const workflow = new FakeSalesWorkflow();
    const members = makeMembers();
    const env = makeTestEnv(workflow);
    const taskDeps = makeTaskDeps(db, members);
    const { client } = await connect(env, authFor("org-1", "user-1"), taskDeps);

    const error = await errorOf(
      startTask(client, { year: 2024, months: 18 }, TASKS_META)
    );
    expect(error.code).toBe(MISSING_REQUIRED_CLIENT_CAPABILITY);
    expect(error.code).toBe(-32021);
    expect(error.data).toEqual({
      requiredCapabilities: { elicitation: { form: {} } },
    });
    expect(workflow.created).toHaveLength(0);
    expect(db.tasks).toHaveLength(0);
    expect(db.reports).toHaveLength(0);

    const created = await startTask(
      client,
      { year: 2024, months: 18 },
      TASKS_ELICITATION_META
    );
    expect(created.status).toBe("working");
    expect(workflow.created).toHaveLength(1);
    expect(workflow.created[0].params).toMatchObject({
      reportId: created.taskId,
      year: 2024,
      months: 18,
    });
    expect(db.tasks[0].months).toBe(18);
  });

  it("fallback start_sales_report through MCP also refuses over 12 months", async () => {
    const db = new FakeSalesReportDb();
    const workflow = new FakeSalesWorkflow();
    const members = makeMembers();
    const env = makeTestEnv(workflow);
    const taskDeps = makeTaskDeps(db, members);
    const { client } = await connect(env, authFor("org-1", "user-1"), taskDeps);

    const refused: any = await client.callTool({
      name: "start_sales_report",
      arguments: { year: 2024, months: 18 },
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/longer than 12 months/i);
    expect(refused.content[0].text).toMatch(/cannot be skipped/i);
    expect(workflow.created).toHaveLength(0);
    expect(db.reports).toHaveLength(0);
    expect(db.tasks).toHaveLength(0);
  });

  it("stores input_required in the database with months, dates and order count in the form", async () => {
    const db = new FakeSalesReportDb();
    seedLongReportOrders(db);
    const workflow = new FakeSalesWorkflow();
    const members = makeMembers();
    const env = makeTestEnv(workflow);
    const taskDeps = makeTaskDeps(db, members);
    const { client } = await connect(env, authFor("org-1", "user-1"), taskDeps);

    const created = await startTask(client, { year: 2024, months: 18 }, TASKS_ELICITATION_META);
    const params = workflow.created[0].params;
    const handle = runLongWorkflow(env, db, members, params);
    await handle.waitStarted;

    const got = await getTask(client, created.taskId);
    expect(got.status).toBe("input_required");
    expect(got.statusMessage).toMatch(/Waiting for confirmation/i);
    expect(got.statusMessage).toContain("18-month");
    expect(got.statusMessage).toContain("2 orders");
    expect(got.inputRequests).toEqual({
      [SALES_REPORT_CONFIRMATION_INPUT_KEY]: expect.objectContaining({
        method: "elicitation/create",
        params: expect.objectContaining({ mode: "form" }),
      }),
    });
    const inputRequest = got.inputRequests[SALES_REPORT_CONFIRMATION_INPUT_KEY];
    expect(inputRequest.params.message).toContain("18 months");
    expect(inputRequest.params.message).toContain("2023-07-01");
    expect(inputRequest.params.message).toContain("2024-12-31");
    expect(inputRequest.params.message).toContain("2 orders");
    expect(inputRequest.params.message).toMatch(/who started this report/i);
    expect(inputRequest.params.requestedSchema).toMatchObject({
      type: "object",
      properties: {
        confirm: {
          type: "boolean",
          title: expect.any(String),
          description: expect.stringContaining("18-month"),
        },
      },
      required: ["confirm"],
    });
    expect(inputRequest.params.requestedSchema.properties.confirm.description).toContain("2023-07-01");
    expect(inputRequest.params.requestedSchema.properties.confirm.description).toContain("2 orders");

    expect(db.tasks[0].status).toBe("input_required");
    expect(db.tasks[0].status_message).toBe("Waiting for confirmation: 18-month report (2 orders)");
    expect(db.tasks[0].input_requests).toEqual(got.inputRequests);
    expect(db.reports[0].current_step).toBe("awaiting_confirmation");
    expect(SALES_REPORT_CONFIRMATION_TIMEOUT).toBe("1 hour");
    expect(handle.step.stepNames).toContain("wait_for_confirmation");

    // Finish the waiting workflow so no promise is left pending.
    handle.rejectConfirmation(new Error("timeout"));
    const outcome = await handle.workflowPromise;
    expect(outcome.status).toBe("expired");
  });

  it("accepts the starter's answer through tasks/update, resumes the Workflow and completes the task", async () => {
    const db = new FakeSalesReportDb();
    seedLongReportOrders(db);
    const workflow = new FakeSalesWorkflow();
    const members = makeMembers();
    const env = makeTestEnv(workflow);
    const taskDeps = makeTaskDeps(db, members);
    const { client } = await connect(env, authFor("org-1", "user-1"), taskDeps);

    const created = await startTask(client, { year: 2024, months: 18 }, TASKS_ELICITATION_META);
    const params = workflow.created[0].params;
    const handle = runLongWorkflow(env, db, members, params, async () => ({
      type: SALES_REPORT_APPROVAL_EVENT,
      payload: { approverUserId: "user-admin", orgId: "org-1", reportId: created.taskId },
      timestamp: new Date(),
    }));
    await handle.waitStarted;

    const updated = await updateTask(client, created.taskId, {
      [SALES_REPORT_CONFIRMATION_INPUT_KEY]: {
        action: "accept",
        content: { confirm: true },
      },
    });
    expect(updated.resultType).toBe("complete");
    expect(workflow.events).toHaveLength(1);
    expect(workflow.events[0]).toMatchObject({
      id: created.taskId,
      type: SALES_REPORT_CONFIRMATION_EVENT,
      payload: {
        orgId: "org-1",
        reportId: created.taskId,
        userId: "user-1",
        confirmed: true,
        answerUserId: "user-1",
        inputResponses: {
          [SALES_REPORT_CONFIRMATION_INPUT_KEY]: {
            action: "accept",
            content: { confirm: true },
          },
        },
      },
    });
    expect(db.tasks[0].status).toBe("working");
    expect(db.tasks[0].input_responses[SALES_REPORT_CONFIRMATION_INPUT_KEY]).toEqual({
      action: "accept",
      content: { confirm: true },
    });

    handle.resolveConfirmation(workflow.events[0]);
    const outcome = await handle.workflowPromise;
    expect(outcome.status).toBe("published");
    if (outcome.status !== "published") return;
    const summary = outcome.summary as SalesReportSummary;
    expect(summary).toMatchObject({
      reportId: created.taskId,
      year: 2024,
      months: 18,
      startDate: "2023-07-01",
      endDate: "2024-12-31",
      totalRevenue: 20,
      totalUnits: 3,
    });
    expect(summary.monthly).toHaveLength(18);
    expect(handle.step.stepNames).toContain("verify_confirmation_authority");
    expect(handle.step.stepNames).toContain("read_orders_page_1");

    expect(db.tasks[0]).toMatchObject({
      status: "completed",
      status_message: "Report published",
    });
    expect(db.reports[0]).toMatchObject({
      status: "published",
      current_step: "published",
      approved_by: "user-admin",
    });
    const completed = await getTask(client, created.taskId);
    expect(completed.status).toBe("completed");
    expect(completed.statusMessage).toBe("Report published");
    expect(completed.result).toMatchObject({
      content: [expect.objectContaining({ type: "text" })],
      structuredContent: {
        status: "published",
        reportId: created.taskId,
        months: 18,
        startDate: "2023-07-01",
        endDate: "2024-12-31",
      },
    });
    expect(completed.result.structuredContent).toEqual({
      status: "published",
      ...shortReportSummary(summary),
    });
  });

  it("rejects invalid answer shapes with -32602 without sending an event", async () => {
    const db = new FakeSalesReportDb();
    seedLongReportOrders(db);
    const workflow = new FakeSalesWorkflow();
    const members = makeMembers();
    const env = makeTestEnv(workflow);
    const taskDeps = makeTaskDeps(db, members);
    const { client } = await connect(env, authFor("org-1", "user-1"), taskDeps);

    const created = await startTask(client, { year: 2024, months: 18 }, TASKS_ELICITATION_META);
    const handle = runLongWorkflow(env, db, members, workflow.created[0].params);
    await handle.waitStarted;

    const error = await errorOf(
      updateTask(client, created.taskId, {
        [SALES_REPORT_CONFIRMATION_INPUT_KEY]: { action: "accept", content: {} },
      })
    );
    expect(error.code).toBe(-32602);
    expect(error.message).toMatch(/elicitation\/create/i);
    expect(workflow.events).toHaveLength(0);
    expect(db.tasks[0].status).toBe("input_required");

    handle.rejectConfirmation(new Error("timeout"));
    await handle.workflowPromise;
  });

  it("cancels the task and report when the confirmation is declined", async () => {
    const db = new FakeSalesReportDb();
    seedLongReportOrders(db);
    const workflow = new FakeSalesWorkflow();
    const members = makeMembers();
    const env = makeTestEnv(workflow);
    const taskDeps = makeTaskDeps(db, members);
    const { client } = await connect(env, authFor("org-1", "user-1"), taskDeps);

    const created = await startTask(client, { year: 2024, months: 18 }, TASKS_ELICITATION_META);
    const handle = runLongWorkflow(env, db, members, workflow.created[0].params);
    await handle.waitStarted;

    await updateTask(client, created.taskId, {
      [SALES_REPORT_CONFIRMATION_INPUT_KEY]: { action: "decline" },
    });
    expect(workflow.events).toHaveLength(1);
    expect(workflow.events[0].payload.confirmed).toBe(false);
    handle.resolveConfirmation(workflow.events[0]);
    const outcome = await handle.workflowPromise;
    expect(outcome.status).toBe("cancelled");
    if (outcome.status === "cancelled") {
      expect(outcome.reason).toMatch(/declined/i);
    }
    expect(db.tasks[0].status).toBe("cancelled");
    expect(db.reports[0]).toMatchObject({
      status: "refused",
      current_step: "cancelled",
      refusal_reason: expect.stringMatching(/declined/i),
    });
  });

  it("refuses get, update and cancel from another company as Task not found", async () => {
    const db = new FakeSalesReportDb();
    seedLongReportOrders(db);
    const workflow = new FakeSalesWorkflow();
    const members = makeMembers();
    const env = makeTestEnv(workflow);
    const taskDeps = makeTaskDeps(db, members);
    const owner = await connect(env, authFor("org-1", "user-1"), taskDeps);
    const otherCompany = await connect(env, authFor("org-2", "user-3", "admin"), taskDeps);
    const sameCompanyOtherUser = await connect(env, authFor("org-1", "user-2"), taskDeps);

    const created = await startTask(
      owner.client,
      { year: 2024, months: 18 },
      TASKS_ELICITATION_META
    );
    const handle = runLongWorkflow(env, db, members, workflow.created[0].params);
    await handle.waitStarted;

    for (const foreign of [otherCompany.client, sameCompanyOtherUser.client]) {
      const getError = await errorOf(getTask(foreign, created.taskId));
      expect(getError.code).toBe(-32602);
      expect(getError.message).toContain("Task not found");
      expect(getError.message).not.toContain(created.taskId);

      const updateError = await errorOf(
        updateTask(foreign, created.taskId, {
          [SALES_REPORT_CONFIRMATION_INPUT_KEY]: {
            action: "accept",
            content: { confirm: true },
          },
        })
      );
      expect(updateError.code).toBe(-32602);
      expect(updateError.message).toContain("Task not found");

      const cancelError = await errorOf(cancelTask(foreign, created.taskId));
      expect(cancelError.code).toBe(-32602);
      expect(cancelError.message).toContain("Task not found");
    }

    expect(workflow.events).toHaveLength(0);
    expect(workflow.terminated).toHaveLength(0);
    expect(db.tasks[0].status).toBe("input_required");
    expect(db.reports[0].status).toBe("running");
    expect(db.reports[0].current_step).toBe("awaiting_confirmation");

    handle.rejectConfirmation(new Error("timeout"));
    await handle.workflowPromise;
  });

  it("cancel terminates the Workflow, updates the reports row and stays final against late steps", async () => {
    const db = new FakeSalesReportDb();
    seedLongReportOrders(db);
    const workflow = new FakeSalesWorkflow();
    const members = makeMembers();
    const env = makeTestEnv(workflow);
    const taskDeps = makeTaskDeps(db, members);
    const { client } = await connect(env, authFor("org-1", "user-1"), taskDeps);

    const created = await startTask(client, { year: 2024, months: 18 }, TASKS_ELICITATION_META);
    const handle = runLongWorkflow(env, db, members, workflow.created[0].params);
    await handle.waitStarted;

    const cancelled = await cancelTask(client, created.taskId);
    expect(cancelled.resultType).toBe("complete");
    expect(workflow.terminated).toEqual([created.taskId]);
    expect(db.tasks[0]).toMatchObject({
      status: "cancelled",
      status_message: "Report cancelled by the user.",
    });
    expect(db.reports[0]).toMatchObject({
      status: "refused",
      current_step: "cancelled",
      refusal_reason: "Report cancelled by the user.",
    });

    const second = await cancelTask(client, created.taskId);
    expect(second.resultType).toBe("complete");
    expect(workflow.terminated).toEqual([created.taskId]);

    const got = await getTask(client, created.taskId);
    expect(got.status).toBe("cancelled");
    expect(got.statusMessage).toBe("Report cancelled by the user.");

    // A late Workflow timeout step must not overwrite cancelled/refused.
    handle.rejectConfirmation(new Error("timeout"));
    await handle.workflowPromise;
    expect(db.tasks[0].status).toBe("cancelled");
    expect(db.tasks[0].status_message).toBe("Report cancelled by the user.");
    expect(db.reports[0].status).toBe("refused");
    expect(db.reports[0].current_step).toBe("cancelled");
  });

  it("keeps completed and failed tasks final against late cancel or Workflow steps", async () => {
    const db = new FakeSalesReportDb();
    const workflow = new FakeSalesWorkflow();
    const members = makeMembers();
    const env = makeTestEnv(workflow);
    const taskDeps = makeTaskDeps(db, members);
    const { client } = await connect(env, authFor("org-1", "user-1"), taskDeps);

    db.tasks.push({
      org_id: "org-1",
      task_id: "task-completed",
      started_by: "user-1",
      year: 2024,
      months: 12,
      status: "completed",
      status_message: "Report published",
      input_requests: null,
      input_responses: null,
      result: {
        content: [{ type: "text", text: "done" }],
        structuredContent: { status: "published" },
      },
      error: null,
      ttl_ms: SALES_REPORT_TASK_TTL_MS,
      poll_interval_ms: SALES_REPORT_TASK_POLL_INTERVAL_MS,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-02T00:00:00.000Z",
    });
    db.reports.push({
      org_id: "org-1",
      report_id: "task-completed",
      started_by: "user-1",
      year: 2024,
      status: "published",
      current_step: "published",
      summary: null,
      error: null,
      refusal_reason: null,
      approved_by: "user-admin",
      approved_at: "2026-01-02T00:00:00.000Z",
      published_at: "2026-01-02T00:00:00.000Z",
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-02T00:00:00.000Z",
    });
    db.tasks.push({
      org_id: "org-1",
      task_id: "task-failed",
      started_by: "user-1",
      year: 2024,
      months: 12,
      status: "failed",
      status_message: "boom",
      input_requests: null,
      input_responses: null,
      result: null,
      error: { code: -32603, message: "boom" },
      ttl_ms: SALES_REPORT_TASK_TTL_MS,
      poll_interval_ms: SALES_REPORT_TASK_POLL_INTERVAL_MS,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-02T00:00:00.000Z",
    });
    db.reports.push({
      org_id: "org-1",
      report_id: "task-failed",
      started_by: "user-1",
      year: 2024,
      status: "failed",
      current_step: "failed",
      summary: null,
      error: "boom",
      refusal_reason: null,
      approved_by: null,
      approved_at: null,
      published_at: null,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-02T00:00:00.000Z",
    });

    expect((await cancelTask(client, "task-completed")).resultType).toBe("complete");
    expect((await cancelTask(client, "task-failed")).resultType).toBe("complete");
    expect(workflow.terminated).toEqual([]);

    await updateTask(client, "task-completed", {
      [SALES_REPORT_CONFIRMATION_INPUT_KEY]: { action: "accept", content: { confirm: true } },
    });
    expect(workflow.events).toHaveLength(0);

    const completed = await getTask(client, "task-completed");
    expect(completed.status).toBe("completed");
    expect(completed.result).toEqual({
      resultType: "complete",
      content: [{ type: "text", text: "done" }],
      structuredContent: { status: "published" },
    });
    const failed = await getTask(client, "task-failed");
    expect(failed.status).toBe("failed");
    expect(failed.error).toEqual({ code: -32603, message: "boom" });

    // Late Workflow execution sees terminal report rows and changes nothing.
    for (const taskId of ["task-completed", "task-failed"]) {
      const step = new FakeStep();
      const outcome = await executeSalesReport(
        {
          orgId: "org-1",
          userId: "user-1",
          requestId: "req-late",
          reportId: taskId,
          year: 2024,
        },
        step as any,
        env,
        makeWorkflowDeps(db, members)
      );
      expect(outcome.status).toBe("cancelled");
    }
    expect(db.tasks.find((t) => t.task_id === "task-completed")?.status).toBe("completed");
    expect(db.tasks.find((t) => t.task_id === "task-failed")?.status).toBe("failed");
    expect(db.reports.find((r) => r.report_id === "task-completed")?.status).toBe("published");
    expect(db.reports.find((r) => r.report_id === "task-failed")?.status).toBe("failed");
  });

  it("marks both task and report failed when starting the Workflow fails", async () => {
    const db = new FakeSalesReportDb();
    const workflow = new FakeSalesWorkflow();
    workflow.failCreate = new Error("workflow create failed");
    const members = makeMembers();
    const env = makeTestEnv(workflow);
    const taskDeps = makeTaskDeps(db, members);
    const { client } = await connect(env, authFor("org-1", "user-1"), taskDeps);

    const created = await startTask(client, {}, TASKS_META);
    expect(created.resultType).toBe("task");
    expect(created.taskId).toMatch(UUID);
    expect(created.status).toBe("failed");
    expect(created.statusMessage).toBe("Report Workflow could not be started.");
    expect(db.tasks[0]).toMatchObject({
      status: "failed",
      status_message: "Report Workflow could not be started.",
    });
    expect(db.tasks[0].error).toEqual({
      code: -32603,
      message: "Report Workflow could not be started.",
    });
    expect(db.reports[0]).toMatchObject({
      status: "failed",
      current_step: "failed",
      error: "Report Workflow could not be started.",
    });

    const got = await getTask(client, created.taskId);
    expect(got.status).toBe("failed");
    expect(got.error).toEqual({
      code: -32603,
      message: "Report Workflow could not be started.",
    });

    // Missing Workflow binding takes the same failure path.
    const db2 = new FakeSalesReportDb();
    const env2 = makeTestEnv(undefined);
    const deps2 = makeTaskDeps(db2, members);
    const second = await connect(env2, authFor("org-1", "user-1"), deps2);
    const created2 = await startTask(second.client, {}, TASKS_META);
    expect(created2.status).toBe("failed");
    expect(created2.statusMessage).toMatch(/binding is not configured/i);
    expect(db2.tasks[0].status).toBe("failed");
    expect(db2.reports[0].status).toBe("failed");
  });

  it("cancels the task when a removed starter's answer reaches the store", async () => {
    const db = new FakeSalesReportDb();
    seedLongReportOrders(db);
    const workflow = new FakeSalesWorkflow();
    const members = makeMembers();
    const env = makeTestEnv(workflow);
    const taskDeps = makeTaskDeps(db, members);
    const { client } = await connect(env, authFor("org-1", "user-1"), taskDeps);

    const created = await startTask(client, { year: 2024, months: 18 }, TASKS_ELICITATION_META);
    const handle = runLongWorkflow(env, db, members, workflow.created[0].params);
    await handle.waitStarted;

    members.set("user-1", null);
    const updated = await updateTask(client, created.taskId, {
      [SALES_REPORT_CONFIRMATION_INPUT_KEY]: {
        action: "accept",
        content: { confirm: true },
      },
    });
    expect(updated.resultType).toBe("complete");
    expect(workflow.events).toHaveLength(0);
    expect(workflow.terminated).toEqual([created.taskId]);
    expect(db.tasks[0].status).toBe("cancelled");
    expect(db.tasks[0].status_message).toMatch(/no longer a member/i);
    expect(db.reports[0]).toMatchObject({
      status: "refused",
      current_step: "cancelled",
      refusal_reason: expect.stringMatching(/no longer a member/i),
    });

    const got = await getTask(client, created.taskId);
    expect(got.status).toBe("cancelled");
    expect(got.statusMessage).toMatch(/no longer a member/i);

    // The waiting Workflow also times out to a removed user, without overwriting.
    handle.rejectConfirmation(new Error("timeout"));
    const outcome = await handle.workflowPromise;
    expect(outcome.status).toBe("cancelled");
    expect(db.tasks[0].status).toBe("cancelled");
    expect(db.reports[0].status).toBe("refused");
  });

  it("checks membership again inside the Workflow after it resumes", async () => {
    const db = new FakeSalesReportDb();
    seedLongReportOrders(db);
    const workflow = new FakeSalesWorkflow();
    const members = makeMembers();
    const env = makeTestEnv(workflow);
    const taskDeps = makeTaskDeps(db, members);
    const { client } = await connect(env, authFor("org-1", "user-1"), taskDeps);

    const created = await startTask(client, { year: 2024, months: 18 }, TASKS_ELICITATION_META);
    const handle = runLongWorkflow(env, db, members, workflow.created[0].params);
    await handle.waitStarted;

    await updateTask(client, created.taskId, {
      [SALES_REPORT_CONFIRMATION_INPUT_KEY]: {
        action: "accept",
        content: { confirm: true },
      },
    });
    expect(workflow.events).toHaveLength(1);

    members.set("user-1", null);
    handle.resolveConfirmation(workflow.events[0]);
    const outcome = await handle.workflowPromise;
    expect(outcome.status).toBe("cancelled");
    if (outcome.status === "cancelled") {
      expect(outcome.reason).toMatch(/no longer a member/i);
    }
    expect(handle.step.stepNames).toContain("verify_confirmation_authority");
    expect(handle.step.stepNames).not.toContain("read_orders_page_1");
    expect(handle.step.stepNames).not.toContain("publish_report");
    expect(db.tasks[0].status).toBe("cancelled");
    expect(db.tasks[0].status_message).toMatch(/no longer a member/i);
    expect(db.reports[0]).toMatchObject({
      status: "refused",
      current_step: "cancelled",
      refusal_reason: expect.stringMatching(/no longer a member/i),
    });
  });

  it("cancels on timeout when the starter was removed, and expires when still a member", async () => {
    for (const removed of [true, false]) {
      const db = new FakeSalesReportDb();
      seedLongReportOrders(db);
      const workflow = new FakeSalesWorkflow();
      const members = makeMembers();
      const env = makeTestEnv(workflow);
      const taskDeps = makeTaskDeps(db, members);
      const { client } = await connect(env, authFor("org-1", "user-1"), taskDeps);

      const created = await startTask(
        client,
        { year: 2024, months: 18 },
        TASKS_ELICITATION_META
      );
      const handle = runLongWorkflow(env, db, members, workflow.created[0].params);
      await handle.waitStarted;

      if (removed) members.set("user-1", null);
      handle.rejectConfirmation(new Error("waitForEvent timed out"));
      const outcome = await handle.workflowPromise;
      expect(handle.step.stepNames).toContain("check_confirmation_timeout_membership");
      if (removed) {
        expect(outcome.status).toBe("cancelled");
        if (outcome.status === "cancelled") {
          expect(outcome.reason).toMatch(/no longer a member/i);
        }
        expect(db.tasks[0].status).toBe("cancelled");
        expect(db.tasks[0].status_message).toMatch(/no longer a member/i);
        expect(db.reports[0]).toMatchObject({
          status: "refused",
          current_step: "cancelled",
          refusal_reason: expect.stringMatching(/no longer a member/i),
        });
      } else {
        expect(outcome.status).toBe("expired");
        if (outcome.status === "expired") {
          expect(outcome.reason).toMatch(/not received within 1 hour/i);
        }
        expect(db.tasks[0].status).toBe("cancelled");
        expect(db.tasks[0].status_message).toMatch(/not received within 1 hour/i);
        expect(db.reports[0]).toMatchObject({
          status: "expired",
          current_step: "expired",
          refusal_reason: expect.stringMatching(/not received within 1 hour/i),
        });
      }
      await client.close();
    }
  });

  it("ends cancelled through the real /mcp route when a removed user's tasks/update is rejected before the store", async () => {
    const db = new FakeSalesReportDb();
    seedLongReportOrders(db);
    const workflow = new FakeSalesWorkflow();
    const members = makeMembers();
    const d1 = new FakeD1(members);
    const env = makeTestEnv(workflow, { DB: d1 });
    const taskDeps = makeTaskDeps(db, members);
    const transport = new StreamableHTTPClientTransport(new URL("https://example.test/mcp"), {
      fetch: (url, init) =>
        handleRequest(new Request(url, init), env, {
          mcpAuthenticate: (_authInstance, handler) => (request) =>
            handler(request, { sub: "user-1" }),
          tasks: taskDeps,
        }),
    });
    const client = new Client(
      { name: "route-tasks-test-client", version: "1.0.0" },
      { versionNegotiation: { mode: "auto" } }
    );
    client.acceptResultType("tools/call", "task");
    await client.connect(transport);
    openCleanups.push(async () => {
      await client.close();
    });

    const created = await startTask(client, { year: 2024, months: 18 }, TASKS_ELICITATION_META);
    expect(created.status).toBe("working");
    const handle = runLongWorkflow(env, db, members, workflow.created[0].params);
    await handle.waitStarted;
    expect(db.tasks[0].status).toBe("input_required");

    // Remove the user from D1 membership. The next tasks/update is rejected by
    // the route's fresh membership check (403) before createServer/TaskStore.
    members.set("user-1", null);
    const rejected = await errorOf(
      updateTask(client, created.taskId, {
        [SALES_REPORT_CONFIRMATION_INPUT_KEY]: {
          action: "accept",
          content: { confirm: true },
        },
      })
    );
    expect(rejected.status ?? rejected.code).toBe(403);
    expect(workflow.events).toHaveLength(0);
    expect(db.tasks[0].status).toBe("input_required");

    // Without a removal wake-up hook, the waiting Workflow's timeout checks
    // membership again and cancels instead of continuing.
    handle.rejectConfirmation(new Error("waitForEvent timed out"));
    const outcome = await handle.workflowPromise;
    expect(outcome.status).toBe("cancelled");
    if (outcome.status === "cancelled") {
      expect(outcome.reason).toMatch(/no longer a member/i);
    }
    expect(db.tasks[0].status).toBe("cancelled");
    expect(db.tasks[0].status_message).toMatch(/no longer a member/i);
    expect(db.reports[0]).toMatchObject({
      status: "refused",
      current_step: "cancelled",
      refusal_reason: expect.stringMatching(/no longer a member/i),
    });
  });

  it("recognises only exact Tasks and form elicitation capability shapes", () => {
    expect(clientDeclaresTasks(undefined)).toBe(false);
    expect(clientDeclaresTasks({})).toBe(false);
    expect(
      clientDeclaresTasks({ "io.modelcontextprotocol/clientCapabilities": {} })
    ).toBe(false);
    expect(
      clientDeclaresTasks({
        "io.modelcontextprotocol/clientCapabilities": { extensions: {} },
      })
    ).toBe(false);
    expect(
      clientDeclaresTasks({
        "io.modelcontextprotocol/clientCapabilities": {
          extensions: { [TASKS_EXTENSION]: false },
        },
      })
    ).toBe(false);
    expect(
      clientDeclaresTasks({
        "io.modelcontextprotocol/clientCapabilities": {
          extensions: { [TASKS_EXTENSION]: null },
        },
      })
    ).toBe(false);
    expect(
      clientDeclaresTasks({
        "io.modelcontextprotocol/clientCapabilities": {
          extensions: { [TASKS_EXTENSION]: {} },
        },
      })
    ).toBe(true);

    expect(clientSupportsElicitationForm(undefined)).toBe(false);
    expect(clientSupportsElicitationForm(requestMeta({}))).toBe(false);
    expect(
      clientSupportsElicitationForm(
        requestMeta({ elicitation: false })
      )
    ).toBe(false);
    expect(
      clientSupportsElicitationForm(
        requestMeta({ elicitation: { url: {} } })
      )
    ).toBe(false);
    expect(
      clientSupportsElicitationForm(
        requestMeta({ elicitation: { form: false } })
      )
    ).toBe(false);
    expect(
      clientSupportsElicitationForm(
        requestMeta({ elicitation: { form: {} } })
      )
    ).toBe(true);
    expect(
      clientSupportsElicitationForm(
        requestMeta({ elicitation: {} })
      )
    ).toBe(true);
  });
});

/**
 * Minimal D1 stand-in for the two selects resolveTenantContext runs:
 * membership (member) and tier (tenants). Returns raw arrays because Drizzle's
 * D1 driver reads selected fields through D1PreparedStatement.raw().
 */
class FakeD1 {
  constructor(private readonly members: Map<string, Member | null>) {}

  prepare(sql: string) {
    const s = sql.toLowerCase();
    return {
      bind: (...params: any[]) => ({
        raw: async () => {
          if (s.includes("from \"member\"") || s.includes("from `member`") || s.includes("from member")) {
            const member = this.members.get(String(params[0]));
            return member ? [[member.orgId, member.role]] : [];
          }
          if (s.includes("from \"tenants\"") || s.includes("from `tenants`") || s.includes("from tenants")) {
            return [["shared"]];
          }
          return [];
        },
        all: async () => ({ results: [] }),
        run: async () => ({ success: true }),
      }),
    } as any;
  }
}
