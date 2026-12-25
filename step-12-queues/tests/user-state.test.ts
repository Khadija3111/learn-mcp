import { describe, it, expect } from "vitest";
import { tenantObjectName } from "../src/tenant";
import { getUserState, userStateName, USER_STATE_SUFFIX } from "../src/user-state";

/**
 * Note on tooling: Workers-runtime Durable Object test tooling
 * (@cloudflare/vitest-pool-workers) is not installed and is not compatible with
 * this step's Vitest 5. Rather than upgrade anything, these tests check the
 * naming and routing logic as plain functions against a fake USER_STATE
 * namespace. The real class, SQLite storage and binding are verified by
 * `wrangler deploy --dry-run` and in the deployed Worker.
 */

const alice = { orgId: "org_acme", userId: "user_shared", action: "read" };
const bobInOtherCompany = { orgId: "org_globex", userId: "user_shared", action: "read" };
const carolSameCompany = { orgId: "org_acme", userId: "user_other", action: "read" };

/** Minimal stand-in for the USER_STATE binding: one fake object per name. */
function fakeEnv() {
  const requestedNames: string[] = [];
  const objects = new Map<string, { name: string }>();
  const env = {
    USER_STATE: {
      getByName(name: string) {
        requestedNames.push(name);
        if (!objects.has(name)) objects.set(name, { name });
        return objects.get(name)!;
      },
    } as unknown as DurableObjectNamespace,
  };
  return { env, requestedNames, objects };
}

describe("UserState naming", () => {
  it("uses the step 7 tenantObjectName helper: org:<orgId>:user:<userId>", () => {
    expect(userStateName(alice)).toBe("org:org_acme:user:user_shared");
    expect(userStateName(alice)).toBe(tenantObjectName(alice, `${USER_STATE_SUFFIX}:${alice.userId}`));
  });

  it("gives the same user ID in two companies two different objects", () => {
    const nameA = userStateName(alice);
    const nameB = userStateName(bobInOtherCompany);
    expect(alice.userId).toBe(bobInOtherCompany.userId);
    expect(nameA).not.toBe(nameB);
    expect(nameA).toContain("org:org_acme:");
    expect(nameB).toContain("org:org_globex:");
  });

  it("routes the same user ID in two companies to two different Durable Objects", () => {
    const { env, requestedNames, objects } = fakeEnv();

    const stubA = getUserState(env, alice);
    const stubB = getUserState(env, bobInOtherCompany);

    expect(requestedNames).toEqual([
      "org:org_acme:user:user_shared",
      "org:org_globex:user:user_shared",
    ]);
    expect(stubA).not.toBe(stubB);
    expect(objects.size).toBe(2);
  });

  it("gives two users in the same company different objects and is stable for one user", () => {
    const { env } = fakeEnv();
    const first = getUserState(env, alice);
    const again = getUserState(env, alice);
    const other = getUserState(env, carolSameCompany);

    expect(again).toBe(first); // same user -> same object every time
    expect(other).not.toBe(first); // different user -> different object
  });

  it("derives the object name only from the verified tenant context, never from extra tool-supplied fields", () => {
    // Anything a tool receives as input (e.g. a forged orgId/userId) is not
    // part of the helper's signature, so it cannot change the object name.
    const withForgedToolInput = {
      ...alice,
      toolInput: { orgId: "org_globex", userId: "someone_else" },
    } as unknown as typeof alice;
    expect(userStateName(withForgedToolInput)).toBe("org:org_acme:user:user_shared");
  });
});
