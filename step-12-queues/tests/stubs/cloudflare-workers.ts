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
