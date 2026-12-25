import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/index";
import { TenantRouter } from "../src/tenant-router";
import {
  DEFAULT_RATE_LIMIT_PER_MINUTE,
  DRAFT_TTL_MS,
  RATE_LIMIT_WINDOW_MS,
  userStateName,
} from "../src/user-state";
import { makeUserStateTestEnv as makeEnv } from "./helpers/fake-user-state";

/**
 * Tests for the UserState write-tool rate limit and the 24-hour draft alarm.
 * Time is controlled with vi.spyOn(Date, "now") and alarms are fired by calling
 * the Durable Object's alarm() method directly, so no production test hook is
 * needed. The Neon save used by submit_draft is mocked.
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
    throw new Error("playbook store is not used in rate-limit-alarm.test.ts");
  },
};

type Auth = { userId: string; orgId: string; role: string; tier: "shared" | "enterprise" };

const alice: Auth = { userId: "user_a", orgId: "org_acme", role: "member", tier: "shared" };
const adminAlice: Auth = { userId: "user_admin", orgId: "org_acme", role: "admin", tier: "shared" };
const bob: Auth = { userId: "user_b", orgId: "org_acme", role: "member", tier: "shared" };

const open: Array<{ server: any; client: Client }> = [];
let logSpy: ReturnType<typeof vi.spyOn>;
const logLines: string[] = [];

async function connect(env: any, auth: Auth) {
  const server = await createServer(env, auth, new TenantRouter(env), "https://example.test", {
    playbookStore,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "rate-limit-alarm-test", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  open.push({ server, client });
  return { server, client };
}

function objectNameFor(auth: Auth): string {
  return userStateName({ orgId: auth.orgId, userId: auth.userId, requestId: "" });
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

describe("per-user write-tool rate limit", () => {
  it("rejects the 21st write call with retry seconds and lets calls through again after 60 seconds", async () => {
    const base = 1_800_000_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(base);
    try {
      const { env } = makeEnv();
      const { client } = await connect(env, alice);

      for (let i = 0; i < DEFAULT_RATE_LIMIT_PER_MINUTE; i++) {
        const res: any = await client.callTool({
          name: "add_to_draft",
          arguments: { productId: "PROD-1", quantity: 1 },
        });
        expect(res.isError).not.toBe(true);
      }

      const rejected: any = await client.callTool({
        name: "add_to_draft",
        arguments: { productId: "PROD-1", quantity: 1 },
      });
      expect(rejected.isError).toBe(true);
      expect(rejected.content[0].text).toMatch(/rate limit/i);
      expect(rejected.content[0].text).toContain("20 write-tool calls");
      expect(rejected.content[0].text).toMatch(/try again in 60 second/i);
      expect(rejected.structuredContent).toMatchObject({ retryAfterSeconds: 60, limit: 20 });
      expect(
        logLines.some((line) => line.startsWith("[UserState] rate_limit_rejected"))
      ).toBe(true);

      // Read-only tools do not count and still work while the write bucket is full.
      for (let i = 0; i < 5; i++) {
        const view: any = await client.callTool({ name: "view_draft", arguments: {} });
        expect(view.isError).not.toBe(true);
      }

      // Still rejected before the window passes; rejected calls were not recorded.
      const stillRejected: any = await client.callTool({
        name: "add_to_draft",
        arguments: { productId: "PROD-1", quantity: 1 },
      });
      expect(stillRejected.isError).toBe(true);

      // At exactly +60s the timestamps are outside the sliding window.
      clock.mockReturnValue(base + RATE_LIMIT_WINDOW_MS);
      const allowedAgain: any = await client.callTool({
        name: "add_to_draft",
        arguments: { productId: "PROD-1", quantity: 1 },
      });
      expect(allowedAgain.isError).not.toBe(true);
    } finally {
      clock.mockRestore();
    }
  });

  it("keeps user B unaffected when user A is at the limit", async () => {
    const base = 1_800_000_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(base);
    try {
      const { env } = makeEnv();
      const a = await connect(env, alice);
      const b = await connect(env, bob);

      for (let i = 0; i < DEFAULT_RATE_LIMIT_PER_MINUTE; i++) {
        const res: any = await a.client.callTool({
          name: "add_to_draft",
          arguments: { productId: "PROD-1", quantity: 1 },
        });
        expect(res.isError).not.toBe(true);
      }
      const aRejected: any = await a.client.callTool({
        name: "add_to_draft",
        arguments: { productId: "PROD-1", quantity: 1 },
      });
      expect(aRejected.isError).toBe(true);

      const bAllowed: any = await b.client.callTool({
        name: "add_to_draft",
        arguments: { productId: "PROD-B", quantity: 2, customerId: "CUST-B" },
      });
      expect(bAllowed.isError).not.toBe(true);
      const bView: any = await b.client.callTool({ name: "view_draft", arguments: {} });
      expect(bView.structuredContent.draft.items).toEqual([
        { productId: "PROD-B", quantity: 2 },
      ]);
    } finally {
      clock.mockRestore();
    }
  });

  it("shares one bucket across write tools and honors RATE_LIMIT_PER_MINUTE", async () => {
    const base = 1_800_000_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(base);
    try {
      const { env } = makeEnv({ RATE_LIMIT_PER_MINUTE: "2" });
      const { client } = await connect(env, adminAlice);

      const add: any = await client.callTool({
        name: "add_to_draft",
        arguments: { productId: "PROD-1", quantity: 1 },
      });
      expect(add.isError).not.toBe(true);

      const view: any = await client.callTool({ name: "view_draft", arguments: {} });
      expect(view.isError).not.toBe(true);

      const settings: any = await client.callTool({
        name: "update_company_settings",
        arguments: { currency: "EUR" },
      });
      expect(settings.isError).not.toBe(true);

      const rejected: any = await client.callTool({
        name: "add_to_draft",
        arguments: { productId: "PROD-2", quantity: 1 },
      });
      expect(rejected.isError).toBe(true);
      expect(rejected.content[0].text).toContain("2 write-tool calls");
      expect(rejected.content[0].text).toMatch(/try again in 60 second/i);
    } finally {
      clock.mockRestore();
    }
  });

  it("counts submit_draft once, not again for the internal create_order logic", async () => {
    const base = 1_800_000_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(base);
    try {
      const { env } = makeEnv({ RATE_LIMIT_PER_MINUTE: "3" });
      const { client } = await connect(env, alice);

      // Call 1: add
      const added: any = await client.callTool({
        name: "add_to_draft",
        arguments: { productId: "PROD-1", quantity: 1, customerId: "CUST-1" },
      });
      expect(added.isError).not.toBe(true);

      // Call 2: submit (internally creates the order, must not use a 3rd slot)
      const submitted: any = await client.callTool({ name: "submit_draft", arguments: {} });
      expect(submitted.isError).not.toBe(true);
      expect(orderSaver.calls.length).toBe(1);

      // Call 3: still allowed
      const addAgain: any = await client.callTool({
        name: "add_to_draft",
        arguments: { productId: "PROD-2", quantity: 1 },
      });
      expect(addAgain.isError).not.toBe(true);

      // Call 4: rejected
      const rejected: any = await client.callTool({
        name: "add_to_draft",
        arguments: { productId: "PROD-3", quantity: 1 },
      });
      expect(rejected.isError).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("24-hour draft clean-up alarm", () => {
  it("clears an old draft, keeps a fresh one, re-checks the last change time and is safe to run twice", async () => {
    const base = 1_800_000_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(base);
    try {
      const { env, objects, storages } = makeEnv();
      const { client } = await connect(env, alice);
      const name = objectNameFor(alice);

      await client.callTool({
        name: "add_to_draft",
        arguments: { productId: "PROD-1", quantity: 1, customerId: "CUST-1" },
      });
      const state = objects.get(name)!;
      const storage = storages.get(name)!;
      expect(await storage.getAlarm()).toBe(base + DRAFT_TTL_MS);

      // view_draft does not move the alarm.
      clock.mockReturnValue(base + 10 * 60 * 60 * 1000);
      await client.callTool({ name: "view_draft", arguments: {} });
      expect(await storage.getAlarm()).toBe(base + DRAFT_TTL_MS);

      // A fresh draft (<24h) is kept, re-armed for its real expiry, and double-running is safe.
      clock.mockReturnValue(base + DRAFT_TTL_MS - 1);
      await (state as any).alarm();
      expect(await storage.getAlarm()).toBe(base + DRAFT_TTL_MS);
      await (state as any).alarm();
      expect(await storage.getAlarm()).toBe(base + DRAFT_TTL_MS);
      const fresh: any = await client.callTool({ name: "view_draft", arguments: {} });
      expect(fresh.structuredContent.draft.empty).toBe(false);

      // At 24 hours old the alarm clears it, logs the clean-up and leaves no alarm.
      clock.mockReturnValue(base + DRAFT_TTL_MS);
      await (state as any).alarm();
      const cleared: any = await client.callTool({ name: "view_draft", arguments: {} });
      expect(cleared.structuredContent.draft.empty).toBe(true);
      expect(await storage.getAlarm()).toBeNull();
      expect(
        logLines.some(
          (line) => line.startsWith("[UserState] alarm_cleanup") && line.includes("lines_removed=1")
        )
      ).toBe(true);

      // Running alarm() again does nothing and does not throw.
      await (state as any).alarm();
      expect(await storage.getAlarm()).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });

  it("moves the alarm on each draft change and removes it on clear or successful submit", async () => {
    const base = 1_800_000_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(base);
    try {
      const { env, objects, storages } = makeEnv();
      const { client } = await connect(env, alice);
      const name = objectNameFor(alice);

      await client.callTool({
        name: "add_to_draft",
        arguments: { productId: "PROD-1", quantity: 1 },
      });
      const state = objects.get(name)!;
      const storage = storages.get(name)!;
      expect(await storage.getAlarm()).toBe(base + DRAFT_TTL_MS);

      clock.mockReturnValue(base + 5 * 60 * 60 * 1000);
      await client.callTool({
        name: "add_to_draft",
        arguments: { productId: "PROD-2", quantity: 1 },
      });
      expect(await storage.getAlarm()).toBe(base + 5 * 60 * 60 * 1000 + DRAFT_TTL_MS);

      // view_draft still does not move it.
      clock.mockReturnValue(base + 6 * 60 * 60 * 1000);
      await client.callTool({ name: "view_draft", arguments: {} });
      expect(await storage.getAlarm()).toBe(base + 5 * 60 * 60 * 1000 + DRAFT_TTL_MS);

      // clear_draft removes the alarm.
      const cleared: any = await client.callTool({ name: "clear_draft", arguments: {} });
      expect(cleared.isError).not.toBe(true);
      expect(await storage.getAlarm()).toBeNull();

      // A successful submit removes the alarm too.
      await client.callTool({
        name: "add_to_draft",
        arguments: { productId: "PROD-3", quantity: 1, customerId: "CUST-1" },
      });
      expect(await storage.getAlarm()).not.toBeNull();
      const submitted: any = await client.callTool({ name: "submit_draft", arguments: {} });
      expect(submitted.isError).not.toBe(true);
      expect(await storage.getAlarm()).toBeNull();

      // A failed submit keeps the draft and its alarm.
      clock.mockReturnValue(base + 7 * 60 * 60 * 1000);
      await client.callTool({
        name: "add_to_draft",
        arguments: { productId: "PROD-4", quantity: 1, customerId: "CUST-1" },
      });
      const alarmBeforeFailure = await storage.getAlarm();
      orderSaver.impl = async () => ({ status: "failed", error: "Customer or product not found." });
      const failed: any = await client.callTool({ name: "submit_draft", arguments: {} });
      expect(failed.isError).toBe(true);
      expect(await storage.getAlarm()).toBe(alarmBeforeFailure);
    } finally {
      clock.mockRestore();
    }
  });

  it("leaves rate-limit data untouched when the alarm clears a stale draft", async () => {
    const base = 1_800_000_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(base - DRAFT_TTL_MS - 1000);
    try {
      const { env, objects, storages } = makeEnv({ RATE_LIMIT_PER_MINUTE: "3" });
      const { client } = await connect(env, adminAlice);

      // Draft changed 24h+1s before base (one write, now outside the 60s window).
      await client.callTool({
        name: "add_to_draft",
        arguments: { productId: "PROD-OLD", quantity: 1 },
      });

      // Fill the 3-call window at base using a write tool that leaves the draft alone.
      clock.mockReturnValue(base);
      for (let i = 0; i < 3; i++) {
        const res: any = await client.callTool({
          name: "update_company_settings",
          arguments: { salesThreshold: 100 + i },
        });
        expect(res.isError).not.toBe(true);
      }

      const name = objectNameFor(adminAlice);
      const state = objects.get(name)!;
      const storage = storages.get(name)!;
      await (state as any).alarm();
      expect(await storage.getAlarm()).toBeNull();
      const view: any = await client.callTool({ name: "view_draft", arguments: {} });
      expect(view.structuredContent.draft.empty).toBe(true);

      // If the alarm had wiped the rate-limit data this call would be allowed.
      const rejected: any = await client.callTool({
        name: "add_to_draft",
        arguments: { productId: "PROD-NEW", quantity: 1 },
      });
      expect(rejected.isError).toBe(true);
      expect(rejected.content[0].text).toMatch(/rate limit/i);
      expect(rejected.content[0].text).toMatch(/try again in 60 second/i);
    } finally {
      clock.mockRestore();
    }
  });
});
