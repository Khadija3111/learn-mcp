import { DurableObject } from "cloudflare:workers";
import { tenantObjectName, type TenantContext, type TenantEnvelope } from "./tenant";

/**
 * Suffix used to route a signed-in user to their own UserState object.
 * tenantObjectName() turns this into org:<orgId>:user:<userId>.
 */
export const USER_STATE_SUFFIX = "user";

/**
 * Build the Durable Object name for a signed-in user.
 *
 * The name comes ONLY from the verified tenant context (the org and userId resolved
 * from the access token plus a fresh membership check), never from tool input:
 * - two users in different companies can share a userId, so orgId must be part of
 *   the name or one company's draft could land in another company's object;
 * - a tool argument like `userId` or `orgId` could be forged by the model/client,
 *   so it must never choose the object.
 */
export function userStateName(ctx: TenantContext | TenantEnvelope): string {
  return tenantObjectName(ctx, `${USER_STATE_SUFFIX}:${ctx.userId}`);
}

/**
 * Get the signed-in user's UserState object.
 * `env.USER_STATE` is the Durable Objects binding from wrangler.jsonc.
 */
export function getUserState(
  env: { USER_STATE: DurableObjectNamespace<UserState> },
  ctx: TenantContext | TenantEnvelope
): DurableObjectStub<UserState> {
  // getByName() returns the one object for this name, anywhere in the world.
  return env.USER_STATE.getByName(userStateName(ctx));
}

/** Draft order storage key inside the per-user Durable Object. */
const DRAFT_KEY = "draft";

/** Storage key for the sliding-window write-tool rate limit (per user). */
export const RATE_LIMIT_KEY = "rateLimit";

/** Exact sliding window for the per-user write-tool rate limit. */
export const RATE_LIMIT_WINDOW_MS = 60 * 1000;

/** Default number of write-tool calls allowed per user per minute. */
export const DEFAULT_RATE_LIMIT_PER_MINUTE = 20;

/** A draft left untouched for this long is removed by the alarm. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

/** How long a submit lock is held if the save outcome is unknown. */
export const SUBMIT_LOCK_MS = 2 * 60 * 1000;

export const MAX_DRAFT_LINES = 20;
export const MAX_LINE_QUANTITY = 1000;

export interface DraftItem {
  productId: string;
  quantity: number;
}

export interface DraftView {
  empty: boolean;
  customerId: string | null;
  items: DraftItem[];
  lineCount: number;
  updatedAt: number | null;
  submitting: boolean;
  retryAfterSeconds: number | null;
}

interface SubmitLock {
  token: string;
  expiresAt: number;
}

interface StoredDraft {
  customerId: string | null;
  items: DraftItem[];
  updatedAt: number;
  submitting: SubmitLock | null;
}

export interface DraftOperationResult {
  ok: boolean;
  message: string;
  draft: DraftView;
}

export interface ViewDraftResult {
  message: string;
  draft: DraftView;
}

export type ClaimSubmitResult =
  | {
      ok: true;
      token: string;
      draft: { customerId: string | null; items: DraftItem[] };
    }
  | {
      ok: false;
      message: string;
      draft: DraftView;
    };

export interface FinishSubmitResult {
  cleared: boolean;
  retryAfterSeconds: number;
  message: string;
}

interface StoredRateLimit {
  timestamps: number[];
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Read RATE_LIMIT_PER_MINUTE from the Worker vars, falling back to 20.
 * Vars arrive as strings, but a numeric JSON value is accepted too.
 */
export function resolveRateLimitPerMinute(raw: unknown): number {
  const parsed =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== ""
        ? Number(raw)
        : Number.NaN;
  if (!Number.isFinite(parsed)) return DEFAULT_RATE_LIMIT_PER_MINUTE;
  const value = Math.floor(parsed);
  return value >= 1 ? value : DEFAULT_RATE_LIMIT_PER_MINUTE;
}

/** Short, non-sensitive id for log lines. */
function shortObjectId(ctx: DurableObjectState): string {
  return ctx.id.toString().slice(0, 8);
}

/**
 * One log line per Durable Object operation:
 * [UserState] <operation> object=<short id> lines=<draft line count>
 * Never include customer ids, product ids, draft contents or tokens.
 */
function logOperation(ctx: DurableObjectState, operation: string, lines: number): void {
  console.log(`[UserState] ${operation} object=${shortObjectId(ctx)} lines=${lines}`);
}

/**
 * Log a rejected write-tool call. The tool name is a fixed internal string and
 * the line carries no user, draft or token data.
 */
function logRateLimitRejected(
  ctx: DurableObjectState,
  toolName: string,
  limit: number,
  retryAfterSeconds: number
): void {
  const safeToolName = toolName.replace(/[^A-Za-z0-9_:-]/g, "_");
  console.log(
    `[UserState] rate_limit_rejected object=${shortObjectId(ctx)} tool=${safeToolName} limit=${limit} retryAfterSeconds=${retryAfterSeconds}`
  );
}

/** Log an alarm clean-up (stale draft removed) without any draft contents. */
function logAlarmCleanup(ctx: DurableObjectState, removedLines: number): void {
  console.log(
    `[UserState] alarm_cleanup object=${shortObjectId(ctx)} lines_removed=${removedLines}`
  );
}

function activeLock(draft: StoredDraft | undefined, now: number): SubmitLock | null {
  if (!draft?.submitting) return null;
  return draft.submitting.expiresAt > now ? draft.submitting : null;
}

function secondsUntil(expiresAt: number, now: number): number {
  return Math.max(1, Math.ceil((expiresAt - now) / 1000));
}

function lockedMessage(retryAfterSeconds: number): string {
  return `A submission is already in progress for your draft. Please try again in ${retryAfterSeconds} second(s).`;
}

function emptyDraftView(): DraftView {
  return {
    empty: true,
    customerId: null,
    items: [],
    lineCount: 0,
    updatedAt: null,
    submitting: false,
    retryAfterSeconds: null,
  };
}

function toDraftView(draft: StoredDraft | undefined, now: number): DraftView {
  if (!draft || draft.items.length === 0) {
    return emptyDraftView();
  }
  const lock = activeLock(draft, now);
  return {
    empty: false,
    customerId: draft.customerId,
    items: draft.items.map((item) => ({ ...item })),
    lineCount: draft.items.length,
    updatedAt: draft.updatedAt,
    submitting: lock !== null,
    retryAfterSeconds: lock ? secondsUntil(lock.expiresAt, now) : null,
  };
}

function formatDraftLines(items: DraftItem[]): string {
  return items.map((item) => `- ${item.productId} x ${item.quantity}`).join("\n");
}

/**
 * Per-user state for the MCP server, one Durable Object per signed-in user.
 * SQLite-backed: the `new_sqlite_classes` migration in wrangler.jsonc selects
 * SQLite storage. Draft operations run in storage transactions so a submit
 * claim, add or clear cannot interleave with another call for the same user.
 */
export class UserState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  /** Stable identity of this object (useful to see which object answered a call). */
  objectId(): string {
    return this.ctx.id.toString();
  }

  /**
   * Check and record one write-tool call for this user in a single transaction.
   *
   * Exact sliding window: only timestamps strictly inside the last 60 seconds
   * count. Allowed calls are appended; rejected calls are NOT recorded, so a
   * client that keeps retrying cannot extend its own lockout.
   *
   * The window lives in storage, not memory: the object can be evicted between
   * requests, and the count must survive that. The read and the write happen in
   * the same transaction with no outside I/O between them, so two concurrent
   * calls for one user cannot both see room.
   */
  async checkWriteRateLimit(toolName: string): Promise<RateLimitResult> {
    const limit = resolveRateLimitPerMinute(
      (this.env as unknown as { RATE_LIMIT_PER_MINUTE?: unknown }).RATE_LIMIT_PER_MINUTE
    );
    return this.ctx.storage.transaction(async (txn) => {
      const now = Date.now();
      const stored = await txn.get<StoredRateLimit>(RATE_LIMIT_KEY);
      const recent = (stored?.timestamps ?? [])
        .filter((timestamp) => timestamp > now - RATE_LIMIT_WINDOW_MS)
        .sort((a, b) => a - b);

      if (recent.length >= limit) {
        const oldest = recent[0];
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000)
        );
        logRateLimitRejected(this.ctx, toolName, limit, retryAfterSeconds);
        // Deliberately no write: a rejected call is not counted.
        return { allowed: false, limit, remaining: 0, retryAfterSeconds };
      }

      const next = [...recent, now];
      await txn.put(RATE_LIMIT_KEY, { timestamps: next });
      return {
        allowed: true,
        limit,
        remaining: limit - next.length,
        retryAfterSeconds: 0,
      };
    });
  }

  /**
   * Add a product to the user's draft, merging quantity with an existing line for
   * the same product. Optionally sets or changes the draft's customer.
   */
  async addToDraft(input: {
    productId: string;
    quantity?: number;
    customerId?: string;
  }): Promise<DraftOperationResult> {
    const quantity = input.quantity ?? 1;
    const result = await this.ctx.storage.transaction(async (txn) => {
      const now = Date.now();
      const stored = await txn.get<StoredDraft>(DRAFT_KEY);
      const lines = stored?.items.length ?? 0;

      if (!input.productId) {
        logOperation(this.ctx, "add_to_draft", lines);
        return {
          ok: false,
          message: "productId is required.",
          draft: toDraftView(stored, now),
        };
      }
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_LINE_QUANTITY) {
        logOperation(this.ctx, "add_to_draft", lines);
        return {
          ok: false,
          message: `quantity must be a whole number from 1 to ${MAX_LINE_QUANTITY}.`,
          draft: toDraftView(stored, now),
        };
      }

      const lock = activeLock(stored, now);
      if (lock) {
        const retryAfterSeconds = secondsUntil(lock.expiresAt, now);
        logOperation(this.ctx, "add_to_draft", lines);
        return {
          ok: false,
          message: lockedMessage(retryAfterSeconds),
          draft: toDraftView(stored, now),
        };
      }

      const items: DraftItem[] = stored
        ? stored.items.map((item) => ({ ...item }))
        : [];
      const existingIndex = items.findIndex((item) => item.productId === input.productId);
      let merged = false;
      if (existingIndex >= 0) {
        const nextQuantity = items[existingIndex].quantity + quantity;
        if (nextQuantity > MAX_LINE_QUANTITY) {
          logOperation(this.ctx, "add_to_draft", lines);
          return {
            ok: false,
            message: `Adding ${quantity} to ${input.productId} would make its quantity ${nextQuantity}; the maximum per line is ${MAX_LINE_QUANTITY}.`,
            draft: toDraftView(stored, now),
          };
        }
        items[existingIndex] = { ...items[existingIndex], quantity: nextQuantity };
        merged = true;
      } else {
        if (items.length >= MAX_DRAFT_LINES) {
          logOperation(this.ctx, "add_to_draft", lines);
          return {
            ok: false,
            message: `Draft already has ${MAX_DRAFT_LINES} line items (the maximum). Remove or clear the draft before adding another product.`,
            draft: toDraftView(stored, now),
          };
        }
        items.push({ productId: input.productId, quantity });
      }

      const customerId =
        input.customerId !== undefined
          ? input.customerId
          : (stored?.customerId ?? null);
      const next: StoredDraft = {
        customerId,
        items,
        updatedAt: now,
        submitting: null,
      };
      await txn.put(DRAFT_KEY, next);
      logOperation(this.ctx, "add_to_draft", next.items.length);

      const action = merged
        ? `Updated ${input.productId} to quantity ${items.find((i) => i.productId === input.productId)!.quantity}`
        : `Added ${input.productId} x ${quantity}`;
      return {
        ok: true,
        message: `${action}. Draft has ${next.items.length} line(s).`,
        draft: toDraftView(next, now),
      };
    });

    if (result.ok) {
      // Every draft change moves the clean-up alarm 24 hours after the change.
      await this.ctx.storage.setAlarm(Date.now() + DRAFT_TTL_MS);
    }
    return result;
  }

  /** View the saved draft without changing it. */
  async viewDraft(): Promise<ViewDraftResult> {
    const now = Date.now();
    const stored = await this.ctx.storage.get<StoredDraft>(DRAFT_KEY);
    const lines = stored?.items.length ?? 0;
    logOperation(this.ctx, "view_draft", lines);

    const draft = toDraftView(stored, now);
    if (draft.empty) {
      return {
        message: "Your draft is empty. Use add_to_draft to add products.",
        draft,
      };
    }

    const customerLine = draft.customerId
      ? `Customer: ${draft.customerId}`
      : "Customer: (not set; pass customerId to add_to_draft)";
    let message = [
      "Draft order",
      customerLine,
      `Items (${draft.lineCount}):`,
      formatDraftLines(draft.items),
    ].join("\n");
    if (draft.submitting && draft.retryAfterSeconds !== null) {
      message += `\nSubmission in progress; retry after ${draft.retryAfterSeconds} second(s).`;
    } else {
      message += "\nReady to submit with submit_draft.";
    }
    return { message, draft };
  }

  /** Clear the saved draft. Refused while a submission lock is active. */
  async clearDraft(): Promise<DraftOperationResult> {
    const result = await this.ctx.storage.transaction(async (txn) => {
      const now = Date.now();
      const stored = await txn.get<StoredDraft>(DRAFT_KEY);
      const lines = stored?.items.length ?? 0;
      const lock = activeLock(stored, now);
      if (lock) {
        const retryAfterSeconds = secondsUntil(lock.expiresAt, now);
        logOperation(this.ctx, "clear_draft", lines);
        return {
          ok: false,
          message: lockedMessage(retryAfterSeconds),
          draft: toDraftView(stored, now),
        };
      }

      await txn.delete(DRAFT_KEY);
      logOperation(this.ctx, "clear_draft", 0);
      if (lines === 0) {
        return {
          ok: true,
          message: "Your draft is already empty.",
          draft: emptyDraftView(),
        };
      }
      return {
        ok: true,
        message: `Draft cleared (${lines} line(s) removed).`,
        draft: emptyDraftView(),
      };
    });

    if (result.ok) {
      // Clearing a draft (even an already empty one) removes its clean-up alarm.
      await this.ctx.storage.deleteAlarm();
    }
    return result;
  }

  /**
   * Atomically mark the draft as submitting and return a snapshot with a token.
   * While an unexpired lock exists, another claim is refused with a retry hint.
   * An empty draft is refused before any lock is taken.
   */
  async claimDraftForSubmit(): Promise<ClaimSubmitResult> {
    return this.ctx.storage.transaction(async (txn) => {
      const now = Date.now();
      const stored = await txn.get<StoredDraft>(DRAFT_KEY);
      const lines = stored?.items.length ?? 0;

      if (!stored || stored.items.length === 0) {
        logOperation(this.ctx, "submit_draft", 0);
        return {
          ok: false,
          message: "Your draft is empty. Add products with add_to_draft before submitting.",
          draft: emptyDraftView(),
        };
      }

      const lock = activeLock(stored, now);
      if (lock) {
        const retryAfterSeconds = secondsUntil(lock.expiresAt, now);
        logOperation(this.ctx, "submit_draft", lines);
        return {
          ok: false,
          message: lockedMessage(retryAfterSeconds),
          draft: toDraftView(stored, now),
        };
      }

      const token = crypto.randomUUID();
      const next: StoredDraft = {
        ...stored,
        submitting: { token, expiresAt: now + SUBMIT_LOCK_MS },
      };
      await txn.put(DRAFT_KEY, next);
      logOperation(this.ctx, "submit_draft", next.items.length);

      return {
        ok: true,
        token,
        draft: {
          customerId: next.customerId,
          items: next.items.map((item) => ({ ...item })),
        },
      };
    });
  }

  /**
   * Finish a claimed submit:
   * - "saved": clear the draft, but only if the token still matches;
   * - "failed": release the lock and keep the draft;
   * - "unknown": keep the lock until it expires so a retry cannot duplicate.
   */
  async finishSubmit(
    token: string,
    outcome: "saved" | "failed" | "unknown"
  ): Promise<FinishSubmitResult> {
    const result = await this.ctx.storage.transaction(async (txn) => {
      const now = Date.now();
      const stored = await txn.get<StoredDraft>(DRAFT_KEY);
      const lines = stored?.items.length ?? 0;

      if (!stored || !stored.submitting || stored.submitting.token !== token) {
        logOperation(this.ctx, "finish_submit", lines);
        return {
          cleared: false,
          retryAfterSeconds: 0,
          message: "The submission lock no longer belongs to this request.",
        };
      }

      if (outcome === "saved") {
        await txn.delete(DRAFT_KEY);
        logOperation(this.ctx, "finish_submit", 0);
        return {
          cleared: true,
          retryAfterSeconds: 0,
          message: "Draft cleared.",
        };
      }

      if (outcome === "failed") {
        const released: StoredDraft = { ...stored, submitting: null };
        await txn.put(DRAFT_KEY, released);
        logOperation(this.ctx, "finish_submit", released.items.length);
        return {
          cleared: false,
          retryAfterSeconds: 0,
          message: "Lock released and draft kept.",
        };
      }

      // Unknown save outcome: keep the lock until its expiry.
      const retryAfterSeconds = secondsUntil(stored.submitting.expiresAt, now);
      logOperation(this.ctx, "finish_submit", lines);
      return {
        cleared: false,
        retryAfterSeconds,
        message: `Draft kept locked for ${retryAfterSeconds} more second(s).`,
      };
    });

    if (result.cleared) {
      // A submitted draft is gone, so its clean-up alarm is no longer needed.
      await this.ctx.storage.deleteAlarm();
    }
    return result;
  }

  /**
   * Alarm handler: clear a draft that has not changed for 24 hours.
   *
   * It re-reads `updatedAt` inside a transaction, so it is safe to run twice and
   * will not delete a fresh draft. It deletes only the draft key and never the
   * rate-limit data.
   *
   * When no requests arrive, Cloudflare evicts the object from memory, but its
   * storage and any scheduled alarm persist. The alarm wakes a new instance of
   * the object to run this method, so stale drafts are cleaned up with no cron
   * job and no incoming traffic.
   */
  async alarm(): Promise<void> {
    const now = Date.now();
    const outcome = await this.ctx.storage.transaction(async (txn) => {
      const stored = await txn.get<StoredDraft>(DRAFT_KEY);
      if (!stored || stored.items.length === 0) {
        return { kind: "none" as const };
      }
      const expiresAt = stored.updatedAt + DRAFT_TTL_MS;
      if (now >= expiresAt) {
        await txn.delete(DRAFT_KEY);
        return { kind: "cleared" as const, lines: stored.items.length };
      }
      return { kind: "fresh" as const, expiresAt };
    });

    if (outcome.kind === "cleared") {
      // The alarm has fired; make sure none remains and log the clean-up.
      await this.ctx.storage.deleteAlarm();
      logAlarmCleanup(this.ctx, outcome.lines);
    } else if (outcome.kind === "fresh") {
      // The draft changed after this alarm was set (or alarm() ran early):
      // keep it and re-arm for its real expiry. Running again is harmless.
      await this.ctx.storage.setAlarm(outcome.expiresAt);
    }
  }
}
