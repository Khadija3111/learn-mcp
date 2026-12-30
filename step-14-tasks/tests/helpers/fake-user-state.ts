import { UserState } from "../../src/user-state";

/**
 * Shared in-process stand-ins for the UserState Durable Object in Node tests.
 * The real Worker uses Cloudflare's SQLite-backed Durable Object storage and
 * alarms; here a serialized in-memory map with alarm methods is enough.
 */

export type FakeTxn = {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
};

export class FakeStorage {
  private data = new Map<string, unknown>();
  private tail: Promise<void> = Promise.resolve();
  private alarmTime: number | null = null;

  async get<T>(key: string): Promise<T | undefined> {
    const value = this.data.get(key);
    return value === undefined ? undefined : (structuredClone(value) as T);
  }

  async put<T>(key: string, value: T): Promise<void> {
    this.data.set(key, structuredClone(value));
  }

  async delete(key: string): Promise<boolean> {
    return this.data.delete(key);
  }

  async setAlarm(scheduledTime: number | Date): Promise<void> {
    this.alarmTime =
      scheduledTime instanceof Date ? scheduledTime.getTime() : scheduledTime;
  }

  async getAlarm(): Promise<number | null> {
    return this.alarmTime;
  }

  async deleteAlarm(): Promise<void> {
    this.alarmTime = null;
  }

  async transaction<T>(closure: (txn: FakeTxn) => Promise<T>): Promise<T> {
    let release!: () => void;
    const previous = this.tail;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      const backup = new Map(this.data);
      const txn: FakeTxn = {
        get: async <V>(key: string) => {
          const value = this.data.get(key);
          return value === undefined ? undefined : (structuredClone(value) as V);
        },
        put: async <V>(key: string, value: V) => {
          this.data.set(key, structuredClone(value));
        },
        delete: async (key: string) => this.data.delete(key),
      };
      try {
        return await closure(txn);
      } catch (err) {
        this.data = backup;
        throw err;
      }
    } finally {
      release();
    }
  }
}

export interface FakeUserStateEnvResult {
  env: any;
  objects: Map<string, UserState>;
  storages: Map<string, FakeStorage>;
}

/**
 * Build a dummy Env with a working USER_STATE namespace backed by FakeStorage.
 * Extra bindings/vars (for example RATE_LIMIT_PER_MINUTE) can be passed in
 * overrides. Never pass real connection strings here.
 */
export function makeUserStateTestEnv(
  overrides: Record<string, unknown> = {}
): FakeUserStateEnvResult {
  const objects = new Map<string, UserState>();
  const storages = new Map<string, FakeStorage>();
  const env: any = {
    DB: {},
    HYPERDRIVE: { connectionString: "postgres://placeholder/placeholder" },
    HYPERDRIVE_ENTERPRISE: { connectionString: "postgres://placeholder/placeholder" },
    SETTINGS: { get: async () => null, put: async () => undefined },
    AI: {},
    ...overrides,
  };
  env.USER_STATE = {
    getByName(name: string) {
      let object = objects.get(name);
      if (!object) {
        const storage = new FakeStorage();
        storages.set(name, storage);
        object = new UserState(
          { id: { toString: () => name }, storage } as any,
          env
        );
        objects.set(name, object);
      }
      return object;
    },
  };
  return { env, objects, storages };
}
