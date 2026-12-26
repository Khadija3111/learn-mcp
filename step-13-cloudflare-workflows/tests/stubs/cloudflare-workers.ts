// Vitest runs in Node, where the virtual `cloudflare:workers` module does not exist.
// This minimal stand-in lets test files import modules that define Durable Object
// classes. It is NOT used by the deployed Worker (Wrangler resolves the real module).
export class DurableObject {
  ctx: unknown;
  env: unknown;
  constructor(ctx: unknown, env: unknown) {
    this.ctx = ctx;
    this.env = env;
  }
}

export class WorkflowEntrypoint<Env = unknown, T = unknown> {
  ctx: unknown;
  protected env: Env;
  constructor(ctx: unknown, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
  async run(_event: unknown, _step: unknown): Promise<unknown> {
    throw new Error("WorkflowEntrypoint.run must be implemented by the Workflow class");
  }
}
