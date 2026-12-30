import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler, type McpServer } from "@modelcontextprotocol/server";

export interface ModernConnection {
  client: Client;
  close: () => Promise<void>;
}

/**
 * Connect a 2026-07-28 (modern) client to a createMcpHandler-wrapped server
 * in-process, using the SDK's documented Streamable HTTP custom fetch path.
 */
export async function connectModern(
  factory: () => Promise<McpServer> | McpServer,
  opts: {
    name?: string;
    version?: string;
    acceptResultTypes?: Array<[method: string, resultType: string]>;
  } = {}
): Promise<ModernConnection> {
  const handler = createMcpHandler(factory);
  const transport = new StreamableHTTPClientTransport(new URL("http://test.local/mcp"), {
    fetch: (url, init) => handler.fetch(new Request(url, init)),
  });
  const client = new Client(
    { name: opts.name ?? "modern-test-client", version: opts.version ?? "1.0.0" },
    { versionNegotiation: { mode: "auto" } }
  );
  for (const [method, resultType] of opts.acceptResultTypes ?? []) {
    client.acceptResultType(method, resultType);
  }
  await client.connect(transport);
  return {
    client,
    close: async () => {
      await client.close();
      await handler.close();
    },
  };
}
