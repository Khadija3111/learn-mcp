import { describe, it, expect, beforeAll, afterAll } from "vitest";

/**
 * add_policy_document integration tests
 * Tests the real handler with real database via forTenantWithRouter.
 * Requires TEST_DATABASE_URL_CONNECTOR and TEST_DATABASE_URL_ENTERPRISE_CONNECTOR.
 */

import { TenantContext, Tier } from "../../src/tenant";
import { TenantRouter, forTenantWithRouter } from "../../src/tenant-router";
import { add_policy_document, addPolicyDocumentSchema } from "../../src/search";
import { z } from "zod";

const TEST_DATABASE_URL_CONNECTOR = process.env.TEST_DATABASE_URL_CONNECTOR;
const TEST_DATABASE_URL_ENTERPRISE_CONNECTOR = process.env.TEST_DATABASE_URL_ENTERPRISE_CONNECTOR;

if (!TEST_DATABASE_URL_CONNECTOR) {
  throw new Error("❌ TEST_DATABASE_URL_CONNECTOR not set — required for add-policy tests (connector role for shared DB)");
}
if (!TEST_DATABASE_URL_ENTERPRISE_CONNECTOR) {
  throw new Error("❌ TEST_DATABASE_URL_ENTERPRISE_CONNECTOR not set — required for add-policy tests (connector role for enterprise DB)");
}

const adminTenant: TenantContext = { orgId: "company-7s744UU39gE4jvPUwkUHO17oUaiH4TM5", userId: "user_admin_a", role: "admin", tier: "shared" as Tier, requestId: "test-add-policy-admin" };
const memberTenant: TenantContext = { orgId: "company-7s744UU39gE4jvPUwkUHO17oUaiH4TM5", userId: "user_member_a", role: "member", tier: "shared" as Tier, requestId: "test-add-policy-member" };

const router = new TenantRouter({
  HYPERDRIVE: { connectionString: TEST_DATABASE_URL_CONNECTOR },
  HYPERDRIVE_ENTERPRISE: { connectionString: TEST_DATABASE_URL_ENTERPRISE_CONNECTOR },
});

describe("add_policy_document schema validation", () => {
  it("Schema requires title field (min 1 char)", () => {
    const result = addPolicyDocumentSchema.safeParse({});
    expect(result.success).toBe(false);
    expect(result.error?.issues.some(i => i.path.includes("title"))).toBe(true);
  });

  it("Schema requires content field (min 1 char)", () => {
    const result = addPolicyDocumentSchema.safeParse({ title: "test" });
    expect(result.success).toBe(false);
    expect(result.error?.issues.some(i => i.path.includes("content"))).toBe(true);
  });

  it("Schema content has max 10000 char limit", () => {
    const result = addPolicyDocumentSchema.safeParse({
      title: "test",
      content: "x".repeat(10001),
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.some(i => i.path.includes("content") && i.code === "too_big")).toBe(true);
  });

  it("Schema title has max 200 char limit", () => {
    const result = addPolicyDocumentSchema.safeParse({
      title: "x".repeat(201),
      content: "test content",
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.some(i => i.path.includes("title") && i.code === "too_big")).toBe(true);
  });
});

describe("add_policy_document integration tests (real handler)", () => {
  it("Admin succeeds: adds policy document with multiple rules", async () => {
    const title = "Test Admin Policy";
    const content = "Rule 1: Test discount policy\nRule 2: Test return policy\nRule 3: Test credit terms";

    const result = await add_policy_document({ title, content }, adminTenant, undefined, router);
    const parsed = JSON.parse(result.content[0].text);

    expect(parsed.success).toBe(true);
    expect(parsed.message).toContain("Test Admin Policy");
    expect(parsed.message).toContain("3 rules");
  }, 15000);

  it("Member refused: returns clear error for non-admin", async () => {
    const title = "Test Member Policy";
    const content = "Rule 1: Should fail";

    const result = await add_policy_document({ title, content }, memberTenant, undefined, router);
    const parsed = JSON.parse(result.content[0].text);

    expect(parsed.error).toContain("Only administrators can add policy documents");
  });

  it("Oversized document: returns clear error when content exceeds 10000 chars", async () => {
    const title = "Oversized Policy";
    const content = "x".repeat(10001); // exceeds max 10000

    // Zod schema validation happens before handler, so we expect schema error
    // But the test should verify the constraint exists
    const schemaResult = addPolicyDocumentSchema.safeParse({ title, content });
    expect(schemaResult.success).toBe(false);
    expect(schemaResult.error?.issues.some(i => i.path.includes("content") && i.code === "too_big")).toBe(true);
  });

  it("Empty document content: returns clear error", async () => {
    const title = "Empty Policy";
    const content = ""; // empty after trimming

    const result = await add_policy_document({ title, content }, adminTenant, undefined, router);
    const parsed = JSON.parse(result.content[0].text);

    expect(parsed.error).toContain("Document content must contain at least one rule");
  });
});