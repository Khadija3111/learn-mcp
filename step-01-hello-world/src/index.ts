import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";

/**
 * Factory function that creates a fresh McpServer instance for each request.
 * This ensures the server is completely stateless - no request data is kept in module scope.
 * A fresh server and transport are created for every incoming request.
 */
function createServer() {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.0.1",
  });

  // Tool 1: greet - takes a required name string and returns a friendly greeting
  server.tool(
    "greet",
    "Return a friendly greeting for the given name",
    {
      name: z.string().describe("The name of the person to greet"),
    },
    async ({ name }) => {
      return {
        content: [
          {
            type: "text",
            text: `Hello, ${name}! Welcome to Stockroom's MCP server.`,
          },
        ],
      };
    }
  );

  // Tool 2: get_time - takes an optional IANA timezone and returns the current time
  server.tool(
    "get_time",
    "Get the current time in the specified timezone (defaults to UTC)",
    {
      timezone: z
        .string()
        .optional()
        .describe("IANA timezone identifier (e.g., 'America/New_York', 'Europe/London', 'Asia/Tokyo')"),
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      try {
        const now = new Date();
        const timeString = new Intl.DateTimeFormat("en-US", {
          timeZone: tz,
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
          timeZoneName: "short",
        }).format(now);

        const dateString = new Intl.DateTimeFormat("en-US", {
          timeZone: tz,
          weekday: "long",
          year: "numeric",
          month: "long",
          day: "numeric",
        }).format(now);

        return {
          content: [
            {
              type: "text",
              text: `Current time in ${tz}: ${timeString} on ${dateString}`,
            },
          ],
        };
      } catch {
        return {
          content: [
            {
              type: "text",
              text: `Error: Invalid timezone "${tz}". Please use a valid IANA timezone identifier (e.g., "America/New_York", "Europe/London", "Asia/Tokyo").`,
            },
          ],
        };
      }
    }
  );

  return server;
}

/**
 * Stateless Streamable HTTP handler: each request gets a fresh server and transport.
 */
async function handleMcpRequest(request: Request): Promise<Response> {
  const server = createServer();
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });

  await server.connect(transport);
  return transport.handleRequest(request);
}

export default { fetch: handleMcpRequest };