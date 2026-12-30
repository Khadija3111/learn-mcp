import http from "node:http";
import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { auth, Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { TasksClientExtension } from "@modelcontextprotocol/client/ext/tasks";

const MCP_URL = "https://learn-mcp-step-14.colearnmcp2026.workers.dev/mcp";
const CALLBACK_HOST = "127.0.0.1";
const CALLBACK_PORT = 6274;
const CALLBACK_PATH = "/oauth/callback";
const CALLBACK_URL = `http://${CALLBACK_HOST}:${CALLBACK_PORT}${CALLBACK_PATH}`;
const CLIENT_METADATA_URL = "https://www.mcpjam.com/.well-known/oauth/client-metadata.json";
const SCOPES = "openid profile email offline_access";
const MODES = new Set(["confirm", "decline", "cancel"]);
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toolResultText(result) {
  if (!isRecord(result) || !Array.isArray(result.content)) return "";
  return result.content
    .filter((item) => isRecord(item) && item.type === "text" && typeof item.text === "string")
    .map((item) => item.text)
    .join("\n");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function openBrowser(url) {
  try {
    let command;
    let args;
    if (process.platform === "win32") {
      command = "rundll32.exe";
      args = ["url.dll,FileProtocolHandler", url];
    } else if (process.platform === "darwin") {
      command = "open";
      args = [url];
    } else {
      command = "xdg-open";
      args = [url];
    }
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    // The sign-in URL is printed too, so a failed browser launch is not fatal.
  }
}

class MemoryOAuthProvider {
  constructor() {
    this._state = randomBytes(32).toString("base64url");
    this._clientInformation = undefined;
    this._tokens = undefined;
    this._codeVerifier = undefined;
    this._discoveryState = undefined;
    this._resourceUrl = undefined;
    this._authorizationServerUrl = undefined;
    this.clientMetadataUrl = CLIENT_METADATA_URL;
    // Never let the SDK print diagnostics that could include token material.
    this.sdkLogger = {};
  }

  get redirectUrl() {
    return CALLBACK_URL;
  }

  get clientMetadata() {
    return {
      redirect_uris: [CALLBACK_URL],
      client_name: "step-14-live-tasks-test",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      application_type: "native",
      scope: SCOPES,
    };
  }

  state() {
    return this._state;
  }

  matchesState(value) {
    if (typeof value !== "string") return false;
    const actual = Buffer.from(value, "utf8");
    const expected = Buffer.from(this._state, "utf8");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  clientInformation() {
    return this._clientInformation;
  }

  saveClientInformation(clientInformation) {
    this._clientInformation = { ...clientInformation };
  }

  tokens() {
    return this._tokens;
  }

  saveTokens(tokens) {
    this._tokens = { ...tokens };
  }

  saveCodeVerifier(codeVerifier) {
    this._codeVerifier = codeVerifier;
  }

  codeVerifier() {
    if (typeof this._codeVerifier !== "string") {
      throw new Error("No PKCE code verifier is available.");
    }
    return this._codeVerifier;
  }

  discoveryState() {
    return this._discoveryState;
  }

  saveDiscoveryState(state) {
    this._discoveryState = state;
  }

  saveResourceUrl(resourceUrl) {
    this._resourceUrl = resourceUrl;
  }

  resourceUrl() {
    return this._resourceUrl;
  }

  saveAuthorizationServerUrl(authorizationServerUrl) {
    this._authorizationServerUrl = authorizationServerUrl;
  }

  authorizationServerUrl() {
    return this._authorizationServerUrl;
  }

  invalidateCredentials(scope) {
    if (scope === "all") {
      this._clientInformation = undefined;
      this._tokens = undefined;
      this._codeVerifier = undefined;
      this._discoveryState = undefined;
      this._resourceUrl = undefined;
      this._authorizationServerUrl = undefined;
    } else if (scope === "client") {
      this._clientInformation = undefined;
    } else if (scope === "tokens") {
      this._tokens = undefined;
    } else if (scope === "verifier") {
      this._codeVerifier = undefined;
    } else if (scope === "discovery") {
      this._discoveryState = undefined;
      this._resourceUrl = undefined;
      this._authorizationServerUrl = undefined;
    }
  }

  redirectToAuthorization(authorizationUrl) {
    console.log("\nSign in to the Step 14 server in your browser.");
    console.log("If the browser does not open, open this URL yourself:");
    console.log(authorizationUrl.toString());
    openBrowser(authorizationUrl.toString());
    console.log(`Waiting for the localhost callback at ${CALLBACK_URL} ...`);
  }

  redactionValues() {
    return [
      this._tokens?.access_token,
      this._tokens?.refresh_token,
      this._tokens?.id_token,
      this._clientInformation?.client_secret,
      this._codeVerifier,
      this._state,
    ].filter((value) => typeof value === "string" && value.length > 0);
  }

  clearSecrets() {
    this._tokens = undefined;
    this._clientInformation = undefined;
    this._codeVerifier = undefined;
    this._state = "";
  }
}

function safeErrorMessage(error, provider) {
  let message = error instanceof Error ? error.message : String(error);
  for (const secret of provider?.redactionValues() ?? []) {
    if (secret.length >= 4) message = message.split(secret).join("[redacted]");
  }
  message = message.replace(
    /("(?:access_token|refresh_token|id_token|client_secret|code_verifier|password)"\s*:\s*")[^"]*(")/gi,
    "$1[redacted]$2"
  );
  message = message.replace(
    /([?&](?:code|state|access_token|refresh_token|id_token|client_secret|code_verifier)=)[^&\s]*/gi,
    "$1[redacted]"
  );
  message = message.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[redacted]");
  return message || "Unknown error";
}

function startCallbackServer(provider) {
  let settled = false;
  let resolveCallback;
  let rejectCallback;
  let callbackServer;
  const callbackPromise = new Promise((resolve, reject) => {
    resolveCallback = resolve;
    rejectCallback = reject;
  });
  // Avoid an unhandled rejection window before the caller awaits it.
  callbackPromise.catch(() => {});

  const fail = (message) => {
    if (settled) return;
    settled = true;
    rejectCallback(new Error(message));
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://${CALLBACK_HOST}:${CALLBACK_PORT}`);
    if (url.pathname !== CALLBACK_PATH) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("Not found.");
      return;
    }

    const params = url.searchParams;
    const errorCode = params.get("error");
    if (errorCode) {
      fail(`Authorization was not completed (${errorCode.replace(/[^A-Za-z0-9_]/g, "") || "error"}).`);
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end("<!doctype html><meta charset=\"utf-8\"><title>Sign-in failed</title><p>Sign-in failed. Return to the terminal for details.</p>");
      return;
    }

    if (!provider.matchesState(params.get("state"))) {
      fail("OAuth callback state did not match this sign-in attempt.");
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end("<!doctype html><meta charset=\"utf-8\"><title>Sign-in failed</title><p>Sign-in failed. Return to the terminal for details.</p>");
      return;
    }

    if (!params.get("code")) {
      fail("OAuth callback did not include an authorization code.");
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end("<!doctype html><meta charset=\"utf-8\"><title>Sign-in failed</title><p>Sign-in failed. Return to the terminal for details.</p>");
      return;
    }

    if (!settled) {
      settled = true;
      resolveCallback(new URLSearchParams(params));
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end("<!doctype html><meta charset=\"utf-8\"><title>Sign-in complete</title><p>Sign-in complete. You can close this tab and return to the terminal.</p>");
  });

  server.on("error", (error) => {
    if (callbackServer === undefined) return;
    fail(error?.code === "EADDRINUSE" ? `Port ${CALLBACK_PORT} is already in use. Stop any process using it and try again.` : "The localhost callback server failed.");
  });

  const listening = new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off("error", onError);
      reject(
        new Error(
          error?.code === "EADDRINUSE"
            ? `Port ${CALLBACK_PORT} is already in use. Stop any process using it (for example MCP Inspector) and try again.`
            : `Could not start the localhost callback server (${error?.code ?? "error"}).`
        )
      );
    };
    server.once("error", onError);
    server.listen(CALLBACK_PORT, CALLBACK_HOST, () => {
      server.off("error", onError);
      callbackServer = server;
      resolve();
    });
  });

  return {
    async start() {
      await listening;
    },
    waitForCallback() {
      return callbackPromise;
    },
    async close() {
      if (callbackServer === undefined) return;
      await new Promise((resolve) => {
        callbackServer.close(() => resolve());
        callbackServer.closeAllConnections?.();
      });
    },
  };
}

function printTaskLine(task, lastLine) {
  let line = `Task status: ${task.status}`;
  if (typeof task.statusMessage === "string" && task.statusMessage.trim().length > 0) {
    line += ` - ${task.statusMessage}`;
  }
  if (task.status === "input_required") {
    const keys = Object.keys(task.inputRequests ?? {});
    if (keys.length > 0) line += ` (waiting for: ${keys.join(", ")})`;
  }
  if (line !== lastLine) {
    console.log(line);
    return line;
  }
  return lastLine;
}

function printFormText(inputRequests) {
  console.log("\nThe task is waiting for input (input_required).");
  for (const [key, request] of Object.entries(inputRequests ?? {})) {
    if (!isRecord(request)) continue;
    console.log(`Form request: ${key}`);
    if (request.method !== "elicitation/create") {
      console.log(`Method: ${String(request.method)} (not a form this script can answer)`);
      continue;
    }
    const params = isRecord(request.params) ? request.params : {};
    if (typeof params.mode === "string") console.log(`Mode: ${params.mode}`);
    if (typeof params.message === "string") console.log(`Message: ${params.message}`);
    const schema = isRecord(params.requestedSchema) ? params.requestedSchema : undefined;
    const properties = schema && isRecord(schema.properties) ? schema.properties : undefined;
    const required = schema && Array.isArray(schema.required) ? schema.required : [];
    if (properties) {
      for (const [name, field] of Object.entries(properties)) {
        if (!isRecord(field)) continue;
        const bits = [];
        if (typeof field.type === "string") bits.push(field.type);
        bits.push(required.includes(name) ? "required" : "optional");
        console.log(`Field: ${name} (${bits.join(", ")})`);
        if (typeof field.title === "string") console.log(`  Title: ${field.title}`);
        if (typeof field.description === "string") console.log(`  Description: ${field.description}`);
      }
    }
  }
}

function booleanFieldName(request) {
  if (!isRecord(request)) return null;
  const params = isRecord(request.params) ? request.params : {};
  const schema = isRecord(params.requestedSchema) ? params.requestedSchema : undefined;
  const properties = schema && isRecord(schema.properties) ? schema.properties : undefined;
  if (properties) {
    for (const [name, field] of Object.entries(properties)) {
      if (isRecord(field) && field.type === "boolean") return name;
    }
  }
  return null;
}

function buildInputResponses(inputRequests, confirmed) {
  const responses = {};
  for (const [key, request] of Object.entries(inputRequests ?? {})) {
    if (!isRecord(request) || request.method !== "elicitation/create") {
      throw new Error(`Unsupported input request "${key}"; not answering automatically.`);
    }
    if (confirmed) {
      const field = booleanFieldName(request);
      if (field === null) {
        throw new Error(`Form "${key}" has no boolean confirmation field; not answering automatically.`);
      }
      responses[key] = { action: "accept", content: { [field]: true } };
    } else {
      responses[key] = { action: "decline" };
    }
  }
  return responses;
}

async function askYesNo(promptText) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const closed = new Promise((_, reject) => {
    rl.once("close", () => reject(new Error("Terminal input closed; stopping without answering the form.")));
  });
  try {
    for (;;) {
      let answer;
      try {
        answer = await Promise.race([rl.question(promptText), closed]);
      } catch {
        throw new Error("No answer was given in the terminal. Stopping without answering the form.");
      }
      const normalized = answer.trim().toLowerCase();
      if (normalized === "yes" || normalized === "y") return true;
      if (normalized === "no" || normalized === "n") return false;
      console.log("Please type yes or no.");
    }
  } finally {
    rl.close();
  }
}

async function fetchReportStatus(client, taskId) {
  try {
    const result = await client.callTool({ name: "get_report_status", arguments: { runId: taskId } });
    const structured = isRecord(result?.structuredContent) ? result.structuredContent : null;
    if (result?.isError) {
      return { error: toolResultText(result) || "Report status lookup failed." };
    }
    if (!structured) {
      return { error: "Report status response had no structured content." };
    }
    return {
      reportId: typeof structured.reportId === "string" ? structured.reportId : null,
      status: typeof structured.status === "string" ? structured.status : null,
      currentStep: typeof structured.currentStep === "string" ? structured.currentStep : null,
    };
  } catch (error) {
    return { error: "Report status lookup failed." };
  }
}

async function run(mode, provider) {
  const callback = startCallbackServer(provider);
  const tasksExtension = new TasksClientExtension();
  const client = new Client(
    { name: "step-14-live-tasks-test", version: "1.0.0" },
    {
      capabilities: { elicitation: { form: {} } },
      extensions: [tasksExtension],
      versionNegotiation: { mode: "auto" },
    }
  );
  let transport;
  let exitCode = 0;

  try {
    console.log(`Step 14 live Tasks test - mode: ${mode}`);
    console.log(`Server: ${MCP_URL}`);

    await callback.start();

    const firstTransport = new StreamableHTTPClientTransport(new URL(MCP_URL), { authProvider: provider });
    transport = firstTransport;
    const authResult = await auth(provider, { serverUrl: MCP_URL });
    if (authResult === "REDIRECT") {
      const callbackParams = await callback.waitForCallback();
      try {
        await firstTransport.finishAuth(callbackParams);
      } finally {
        callbackParams.delete("code");
        callbackParams.delete("state");
      }
    } else {
      console.log("Signed in.");
    }

    await client.connect(firstTransport);
    console.log("Connected with Tasks extension and form elicitation declared.");

    const outcome = await tasksExtension.callTool({
      name: "generate_sales_report",
      arguments: { year: 2026, months: 18 },
    });

    if (outcome.kind !== "task") {
      console.log("generate_sales_report did not return a Task.");
      const text = toolResultText(outcome.result);
      if (text) console.log(text);
      const structured = isRecord(outcome.result?.structuredContent) ? outcome.result.structuredContent : null;
      if (structured && typeof structured.reportId === "string") console.log(`Report ID: ${structured.reportId}`);
      exitCode = 1;
      return;
    }

    const taskId = outcome.task.taskId;
    console.log(`Task ID: ${taskId}`);
    let lastTaskLine = printTaskLine(outcome.task, null);
    let lastReportLine = null;
    let answered = false;
    let cancelSent = false;
    let finalTask = null;
    let stoppedAtApproval = false;

    for (;;) {
      const snapshot = await tasksExtension.get(taskId);
      lastTaskLine = printTaskLine(snapshot, lastTaskLine);

      if (snapshot.status === "input_required") {
        const inputRequests = snapshot.inputRequests ?? {};
        const keys = Object.keys(inputRequests);
        if (!answered && !cancelSent && keys.length > 0) {
          printFormText(inputRequests);
          if (mode === "cancel") {
            console.log("\nCancel mode: calling tasks/cancel instead of answering the form.");
            await tasksExtension.cancel(taskId);
            cancelSent = true;
            console.log("Cancel requested.");
          } else {
            const confirmed = await askYesNo(
              "\nDo you confirm this long report? Type yes to confirm or no to decline: "
            );
            const responses = buildInputResponses(inputRequests, confirmed);
            console.log(`\nSending your answer: ${confirmed ? "confirm" : "decline"}.`);
            await tasksExtension.update(taskId, responses);
            answered = true;
            console.log("Answer sent. Continuing to poll...");
          }
        }
      } else if (snapshot.status === "working") {
        const report = await fetchReportStatus(client, taskId);
        if (report.error) {
          if (lastReportLine !== `Report status unavailable: ${report.error}`) {
            lastReportLine = `Report status unavailable: ${report.error}`;
            console.log(lastReportLine);
          }
        } else {
          const reportLine = `Report status: ${report.status ?? "unknown"}${
            report.currentStep ? ` - step: ${report.currentStep}` : ""
          }`;
          if (reportLine !== lastReportLine) {
            lastReportLine = reportLine;
            console.log(reportLine);
          }
          if (report.status === "awaiting_approval" || report.currentStep === "awaiting_approval") {
            console.log(`\nReport ID: ${report.reportId ?? taskId}`);
            console.log("Stopped at awaiting approval.");
            stoppedAtApproval = true;
            finalTask = snapshot;
            break;
          }
        }
      } else if (TERMINAL_STATUSES.has(snapshot.status)) {
        finalTask = snapshot;
        break;
      }

      const pollInterval = Number.isFinite(snapshot.pollIntervalMs) ? snapshot.pollIntervalMs : 1000;
      await sleep(Math.max(250, pollInterval));
    }

    if (finalTask) {
      if (finalTask.status === "failed") {
        console.log(`Task failed (${finalTask.error?.code ?? "error"}): ${finalTask.error?.message ?? "No error message."}`);
        exitCode = 1;
      } else if (finalTask.status === "completed") {
        const text = toolResultText(finalTask.result);
        if (text) console.log(`Task result: ${text}`);
        const structured = isRecord(finalTask.result?.structuredContent)
          ? finalTask.result.structuredContent
          : null;
        if (structured && typeof structured.reportId === "string") {
          console.log(`Report ID: ${structured.reportId}`);
        }
      } else if (finalTask.status === "cancelled") {
        console.log(`Task ${taskId} is cancelled.`);
      }
    }

    if (!stoppedAtApproval && exitCode === 0) {
      console.log("Done.");
    }
  } finally {
    try {
      await client.close();
    } catch {}
    try {
      await transport?.close();
    } catch {}
    try {
      await callback.close();
    } catch {}
  }

  if (exitCode !== 0) process.exitCode = exitCode;
}

const mode = process.argv[2];
if (!MODES.has(mode) || process.argv.length > 3) {
  console.error("Usage: node scripts/live-tasks-test.mjs <confirm|decline|cancel>");
  process.exit(2);
}

const provider = new MemoryOAuthProvider();
try {
  await run(mode, provider);
} catch (error) {
  console.error(`Error: ${safeErrorMessage(error, provider)}`);
  process.exitCode = 1;
} finally {
  provider.clearSecrets();
}
