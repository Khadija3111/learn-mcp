import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/index";
import { TenantRouter } from "../src/tenant-router";
import { makeUserStateTestEnv as makeEnv } from "./helpers/fake-user-state";

/**
 * Tests for the per-user draft tools (add_to_draft, view_draft, clear_draft,
 * submit_draft). The Durable Object is instantiated in-process against a fake
 * DurableObjectState storage; the Neon save step is mocked at
 * runCreateOrderDetailed so no Postgres connection is opened.
 */

const orderSaver = vi.hoisted(() => ({
  calls: [] as Array<{ orgId: string; input: any }>,
  impl: null as null | ((env: any, orgId: string, input: any) => Promise<any>),
}));

vi.mock("../src/create-order", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/create-order")>();
  return {
    ...actual,
    runCreateOrderDetailed: async (env: any, orgId: string, input: any) => {
      orderSaver.calls.push({ orgId, input });
      if (orderSaver.impl) return orderSaver.impl(env, orgId, input);
      return { status: "created", orderId: "ORD-00001", itemCount: input.items.length };
    },
  };
});

const playbookStore = {
  async load() {
    return null;
  },
  async save() {
    throw new Error("playbook store is not used in drafts.test.ts");
  },
};

type Auth = { userId: string; orgId: string; role: string; tier: "shared" | "enterprise" };

const aliceAuth: Auth = { userId: "user_a", orgId: "org_acme", role: "member", tier: "shared" };
const bobSameOrg: Auth = { userId: "user_b", orgId: "org_acme", role: "member", tier: "shared" };
const aliceOtherOrg: Auth = { userId: "user_a", orgId: "org_globex", role: "member", tier: "shared" };

const open: Array<{ server: any; client: Client }> = [];
let logSpy: ReturnType<typeof vi.spyOn>;
const logLines: string[] = [];

async function connect(env: any, auth: Auth) {
  const server = await createServer(env, auth, new TenantRouter(env), "https://example.test", {
    playbookStore,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "drafts-test", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  open.push({ server, client });
  return { server, client };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  logLines.length = 0;
  logSpy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    logLines.push(args.map(String).join(" "));
  });
});

afterEach(async () => {
  logSpy.mockRestore();
  while (open.length > 0) {
    const { server, client } = open.pop()!;
    await client.close();
    await server.close();
  }
  orderSaver.calls.length = 0;
  orderSaver.impl = null;
});

describe("draft order tools backed by UserState", () => {
  it("keeps a draft across separate tool calls and server instances", async () => {
    const { env, objects } = makeEnv();
    const first = await connect(env, aliceAuth);
    const add: any = await first.client.callTool({
      name: "add_to_draft",
      arguments: { productId: "PROD-1", quantity: 2, customerId: "CUST-1" },
    });
    expect(add.isError).not.toBe(true);

    // A fresh MCP server with the same env still reads the same user's DO.
    const second = await connect(env, aliceAuth);
    const view: any = await second.client.callTool({ name: "view_draft", arguments: {} });
    expect(view.isError).not.toBe(true);
    expect(view.content[0].text).toContain("CUST-1");
    expect(view.content[0].text).toContain("PROD-1 x 2");
    expect(view.structuredContent.draft.items).toEqual([{ productId: "PROD-1", quantity: 2 }]);
    expect(objects.size).toBe(1);
  });

  it("merges the same product quantity and rejects submitting an empty draft", async () => {
    const { env } = makeEnv();
    const { client } = await connect(env, aliceAuth);

    const empty: any = await client.callTool({ name: "submit_draft", arguments: {} });
    expect(empty.isError).toBe(true);
    expect(empty.content[0].text).toMatch(/draft is empty/i);

    await client.callTool({
      name: "add_to_draft",
      arguments: { productId: "PROD-1", quantity: 2, customerId: "CUST-1" },
    });
    const merged: any = await client.callTool({
      name: "add_to_draft",
      arguments: { productId: "PROD-1", quantity: 3 },
    });
    expect(merged.isError).not.toBe(true);
    const view: any = await client.callTool({ name: "view_draft", arguments: {} });
    expect(view.structuredContent.draft.items).toEqual([{ productId: "PROD-1", quantity: 5 }]);
    expect(view.structuredContent.draft.lineCount).toBe(1);
  });

  it("keeps two users' drafts separate, including the same user ID in another company", async () => {
    const { env, objects } = makeEnv();
    const alice = await connect(env, aliceAuth);
    const bob = await connect(env, bobSameOrg);
    const aliceOtherOrgClient = await connect(env, aliceOtherOrg);

    await alice.client.callTool({
      name: "add_to_draft",
      arguments: { productId: "PROD-ALICE", quantity: 1, customerId: "CUST-ALICE" },
    });

    const bobView: any = await bob.client.callTool({ name: "view_draft", arguments: {} });
    expect(bobView.structuredContent.draft.empty).toBe(true);
    expect(bobView.content[0].text).toMatch(/empty/i);

    const otherOrgView: any = await aliceOtherOrgClient.client.callTool({
      name: "view_draft",
      arguments: {},
    });
    expect(otherOrgView.structuredContent.draft.empty).toBe(true);

    const aliceView: any = await alice.client.callTool({ name: "view_draft", arguments: {} });
    expect(aliceView.structuredContent.draft.customerId).toBe("CUST-ALICE");
    expect(aliceView.structuredContent.draft.items).toEqual([
      { productId: "PROD-ALICE", quantity: 1 },
    ]);
    expect(objects.size).toBe(3);
  });

  it("creates only one order when two submits race, then clears the draft", async () => {
    const { env } = makeEnv();
    const first = await connect(env, aliceAuth);
    const second = await connect(env, aliceAuth);
    await first.client.callTool({
      name: "add_to_draft",
      arguments: { productId: "PROD-1", quantity: 2, customerId: "CUST-1" },
    });

    const gate = deferred<any>();
    orderSaver.impl = async () => gate.promise;

    const firstSubmit = first.client.callTool({ name: "submit_draft", arguments: {} });
    while (orderSaver.calls.length === 0) await Promise.resolve();

    const secondResult: any = await second.client.callTool({ name: "submit_draft", arguments: {} });
    expect(secondResult.isError).toBe(true);
    expect(secondResult.content[0].text).toMatch(/try again in \d+ second/i);
    expect(orderSaver.calls.length).toBe(1);

    gate.resolve({ status: "created", orderId: "ORD-00001", itemCount: 1 });
    const firstResult: any = await firstSubmit;
    expect(firstResult.isError).not.toBe(true);
    expect(firstResult.content[0].text).toContain("ORD-00001");
    expect(firstResult.structuredContent).toMatchObject({
      orderId: "ORD-00001",
      itemCount: 1,
      cleared: true,
    });
    expect(orderSaver.calls.length).toBe(1);
    expect(orderSaver.calls[0].orgId).toBe("org_acme");
    expect(orderSaver.calls[0].input).toEqual({
      customerId: "CUST-1",
      items: [{ productId: "PROD-1", quantity: 2 }],
    });

    const view: any = await first.client.callTool({ name: "view_draft", arguments: {} });
    expect(view.structuredContent.draft.empty).toBe(true);
  });

  it("keeps the draft and releases the lock when validation/save fails", async () => {
    const { env } = makeEnv();
    const { client } = await connect(env, aliceAuth);
    await client.callTool({
      name: "add_to_draft",
      arguments: { productId: "PROD-1", quantity: 1, customerId: "CUST-1" },
    });

    orderSaver.impl = async () => ({
      status: "failed",
      error: "Customer or product not found. Check the id and try again.",
    });
    const failed: any = await client.callTool({ name: "submit_draft", arguments: {} });
    expect(failed.isError).toBe(true);
    expect(failed.content[0].text).toContain("Customer or product not found");
    expect(failed.content[0].text).toMatch(/kept/i);

    const view: any = await client.callTool({ name: "view_draft", arguments: {} });
    expect(view.structuredContent.draft.empty).toBe(false);
    expect(view.structuredContent.draft.items).toEqual([{ productId: "PROD-1", quantity: 1 }]);

    // The lock was released, so the next submit reaches the saver again.
    orderSaver.impl = async () => ({ status: "created", orderId: "ORD-00002", itemCount: 1 });
    const retry: any = await client.callTool({ name: "submit_draft", arguments: {} });
    expect(retry.isError).not.toBe(true);
    expect(retry.content[0].text).toContain("ORD-00002");
    expect(orderSaver.calls.length).toBe(2);
  });

  it("keeps the lock on an unknown outcome and blocks add/clear/submit with a retry message", async () => {
    const { env } = makeEnv();
    const { client } = await connect(env, aliceAuth);
    await client.callTool({
      name: "add_to_draft",
      arguments: { productId: "PROD-1", quantity: 1, customerId: "CUST-1" },
    });

    orderSaver.impl = async () => ({
      status: "unknown",
      error: "Could not create order, please try again",
    });
    const unknown: any = await client.callTool({ name: "submit_draft", arguments: {} });
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0].text).toMatch(/check recent orders with list_orders/i);

    const addBlocked: any = await client.callTool({
      name: "add_to_draft",
      arguments: { productId: "PROD-2", quantity: 1 },
    });
    expect(addBlocked.isError).toBe(true);
    expect(addBlocked.content[0].text).toMatch(/try again in \d+ second/i);

    const clearBlocked: any = await client.callTool({ name: "clear_draft", arguments: {} });
    expect(clearBlocked.isError).toBe(true);
    expect(clearBlocked.content[0].text).toMatch(/try again in \d+ second/i);

    const submitBlocked: any = await client.callTool({ name: "submit_draft", arguments: {} });
    expect(submitBlocked.isError).toBe(true);
    expect(submitBlocked.content[0].text).toMatch(/try again in \d+ second/i);

    const view: any = await client.callTool({ name: "view_draft", arguments: {} });
    expect(view.structuredContent.draft.empty).toBe(false);
    expect(view.structuredContent.draft.submitting).toBe(true);
    expect(orderSaver.calls.length).toBe(1);
  });

  it("lets a new submit claim after the 2-minute unknown-outcome lock expires", async () => {
    const base = 1_800_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(base);
    try {
      const { env } = makeEnv();
      const { client } = await connect(env, aliceAuth);
      await client.callTool({
        name: "add_to_draft",
        arguments: { productId: "PROD-1", quantity: 1, customerId: "CUST-1" },
      });

      orderSaver.impl = async () => ({
        status: "unknown",
        error: "Could not create order, please try again",
      });
      const unknown: any = await client.callTool({ name: "submit_draft", arguments: {} });
      expect(unknown.isError).toBe(true);

      orderSaver.impl = async () => ({
        status: "created",
        orderId: "ORD-00003",
        itemCount: 1,
      });
      const stillLocked: any = await client.callTool({ name: "submit_draft", arguments: {} });
      expect(stillLocked.isError).toBe(true);
      expect(orderSaver.calls.length).toBe(1);

      nowSpy.mockReturnValue(base + 2 * 60 * 1000 + 1);
      const retried: any = await client.callTool({ name: "submit_draft", arguments: {} });
      expect(retried.isError).not.toBe(true);
      expect(retried.content[0].text).toContain("ORD-00003");
      expect(orderSaver.calls.length).toBe(2);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("logs one [UserState] line per operation with short object id and line count, no draft contents", async () => {
    const { env } = makeEnv();
    const { client } = await connect(env, aliceAuth);
    await client.callTool({
      name: "add_to_draft",
      arguments: { productId: "PROD-1", quantity: 1, customerId: "CUST-1" },
    });
    await client.callTool({ name: "view_draft", arguments: {} });
    await client.callTool({ name: "clear_draft", arguments: {} });

    const userStateLogs = logLines.filter((line) => line.startsWith("[UserState]"));
    expect(userStateLogs).toHaveLength(3);
    expect(userStateLogs[0]).toMatch(/^\[UserState\] add_to_draft object=\S+ lines=1$/);
    expect(userStateLogs[1]).toMatch(/^\[UserState\] view_draft object=\S+ lines=1$/);
    expect(userStateLogs[2]).toMatch(/^\[UserState\] clear_draft object=\S+ lines=0$/);
    for (const line of userStateLogs) {
      expect(line).not.toContain("CUST-1");
      expect(line).not.toContain("PROD-1");
    }
  });
});
