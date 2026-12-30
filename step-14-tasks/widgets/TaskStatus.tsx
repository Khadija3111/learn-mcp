import React from "react";
import { App } from "@modelcontextprotocol/ext-apps";
import {
  deriveReportStatusView,
  deriveTaskStatusView,
  isTerminalPhase,
  parseReportStatusResult,
  parseToolResult,
  type ReportSummaryView,
  type TaskStatusView,
} from "./task-status-model";

const INITIAL_VIEW: TaskStatusView = {
  phase: "waiting",
  label: "Sales report",
  detail: "Waiting for the report task to start.",
  taskId: null,
  summary: null,
  reportStatus: null,
  currentStep: null,
  workflowStatus: null,
};

function rangeLabel(year?: number, months?: number): string {
  if (year === undefined && months === undefined) return "";
  const resolvedYear = year ?? 2024;
  const resolvedMonths = months ?? 12;
  return resolvedMonths === 12
    ? `${resolvedYear} annual report`
    : `${resolvedMonths}-month report ending ${resolvedYear}`;
}

function statusColor(phase: TaskStatusView["phase"]): { background: string; color: string } {
  switch (phase) {
    case "published":
      return { background: "#dcfce7", color: "#166534" };
    case "input_required":
    case "awaiting_approval":
      return { background: "#fef3c7", color: "#92400e" };
    case "failed":
    case "refused":
    case "expired":
    case "cancelled":
      return { background: "#fee2e2", color: "#991b1b" };
    default:
      return { background: "#dbeafe", color: "#1e40af" };
  }
}

function money(amount: number, currency: string): string {
  return `${amount.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ${currency}`;
}

const SummaryCard: React.FC<{ summary: ReportSummaryView; compact?: boolean }> = ({
  summary,
  compact = false,
}) => {
  const maxRevenue = Math.max(1, ...summary.monthly.map((m) => m.revenue));
  const range =
    summary.startDate && summary.endDate
      ? `${summary.startDate} through ${summary.endDate}`
      : `${summary.year}`;
  return (
    <div style={{ marginTop: 16 }}>
      <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 8 }}>
        {summary.months ? `${summary.months}-month report` : `${summary.year} report`} ({range})
      </div>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
          gap: 8,
          marginBottom: 12,
        }}
      >
        <div style={{ padding: 10, border: "1px solid #e5e7eb", borderRadius: 6 }}>
          <div style={{ fontSize: 11, color: "#6b7280" }}>Total revenue</div>
          <div style={{ fontSize: 18, fontWeight: 600 }}>
            {money(summary.totalRevenue, summary.currency)}
          </div>
        </div>
        <div style={{ padding: 10, border: "1px solid #e5e7eb", borderRadius: 6 }}>
          <div style={{ fontSize: 11, color: "#6b7280" }}>Total units</div>
          <div style={{ fontSize: 18, fontWeight: 600 }}>{summary.totalUnits}</div>
        </div>
        <div style={{ padding: 10, border: "1px solid #e5e7eb", borderRadius: 6 }}>
          <div style={{ fontSize: 11, color: "#6b7280" }}>Products</div>
          <div style={{ fontSize: 18, fontWeight: 600 }}>{summary.productCount}</div>
        </div>
        <div style={{ padding: 10, border: "1px solid #e5e7eb", borderRadius: 6 }}>
          <div style={{ fontSize: 11, color: "#6b7280" }}>Customers</div>
          <div style={{ fontSize: 18, fontWeight: 600 }}>{summary.customerCount}</div>
        </div>
      </div>

      {summary.monthly.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Monthly revenue</div>
          <div style={{ maxHeight: compact ? 180 : 280, overflowY: "auto" }}>
            {summary.monthly.map((row) => (
              <div
                key={row.month}
                style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 3 }}
              >
                <span style={{ width: 62, fontSize: 11 }}>{row.month}</span>
                <div style={{ flex: 1, background: "#f3f4f6", height: 10, borderRadius: 2 }}>
                  <div
                    style={{
                      width: `${Math.max(2, (row.revenue / maxRevenue) * 100)}%`,
                      background: "#3b82f6",
                      height: 10,
                      borderRadius: 2,
                    }}
                  />
                </div>
                <span style={{ width: 150, textAlign: "right", fontSize: 11 }}>
                  {money(row.revenue, summary.currency)} / {row.units} units
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
        {summary.topProducts.length > 0 && (
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Top products</div>
            <table width="100%" cellPadding={3} style={{ fontSize: 12, borderCollapse: "collapse" }}>
              <tbody>
                {summary.topProducts.map((product, i) => (
                  <tr key={`${product.name}-${i}`} style={{ borderBottom: "1px solid #f0f0f0" }}>
                    <td>{product.name}</td>
                    <td style={{ textAlign: "right" }}>{money(product.revenue, summary.currency)}</td>
                    <td style={{ textAlign: "right" }}>{product.units} units</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {summary.topCustomers.length > 0 && (
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Top customers</div>
            <table width="100%" cellPadding={3} style={{ fontSize: 12, borderCollapse: "collapse" }}>
              <tbody>
                {summary.topCustomers.map((customer, i) => (
                  <tr key={`${customer.name}-${i}`} style={{ borderBottom: "1px solid #f0f0f0" }}>
                    <td>{customer.name}</td>
                    <td style={{ textAlign: "right" }}>{money(customer.revenue, summary.currency)}</td>
                    <td style={{ textAlign: "right" }}>{customer.units} units</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export const TaskStatus: React.FC = () => {
  const [view, setView] = React.useState<TaskStatusView>(INITIAL_VIEW);
  const [args, setArgs] = React.useState<{ year?: number; months?: number }>({});
  const [connectionError, setConnectionError] = React.useState<string | null>(null);
  const appRef = React.useRef<App | null>(null);

  React.useEffect(() => {
    const extApp = new App({ name: "TaskStatus", version: "1.0.0" });
    appRef.current = extApp;

    extApp.ontoolinput = (params) => {
      const raw = params.arguments ?? {};
      const year = raw.year !== undefined ? Number(raw.year) : undefined;
      const months = raw.months !== undefined ? Number(raw.months) : undefined;
      setArgs({
        ...(Number.isFinite(year) ? { year } : {}),
        ...(Number.isFinite(months) ? { months } : {}),
      });
    };

    extApp.ontoolresult = (result) => {
      setView(deriveTaskStatusView(parseToolResult(result)));
      setConnectionError(null);
    };

    extApp.ontoolcancelled = (params) => {
      setView({
        phase: "cancelled",
        label: "Report cancelled",
        detail: params.reason ?? "The tool call was cancelled.",
        taskId: null,
        summary: null,
        reportStatus: "cancelled",
        currentStep: "cancelled",
        workflowStatus: null,
      });
    };

    extApp.connect().catch(() => {
      setConnectionError("Failed to connect to the MCP Apps host.");
    });
  }, []);

  const taskId = view.taskId;
  const terminal = isTerminalPhase(view.phase);

  React.useEffect(() => {
    if (!taskId || terminal) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let consecutiveErrors = 0;

    const poll = async () => {
      if (stopped) return;
      let next: TaskStatusView | null = null;
      try {
        const result = await appRef.current?.callServerTool({
          name: "get_report_status",
          arguments: { runId: taskId },
        });
        if (stopped) return;
        const parsed = parseReportStatusResult(result);
        if (parsed.found) {
          consecutiveErrors = 0;
          next = deriveReportStatusView(parsed, taskId);
          setView((previous) => ({
            ...next!,
            summary: next!.summary ?? previous.summary,
          }));
        } else {
          consecutiveErrors++;
          if (consecutiveErrors >= 5) {
            setView((previous) => ({
              ...previous,
              detail: parsed.error
                ? `Waiting for report status (${parsed.error})`
                : "Waiting for report status.",
            }));
          }
        }
      } catch {
        consecutiveErrors++;
        if (consecutiveErrors >= 5) {
          setView((previous) => ({
            ...previous,
            detail: "Waiting for report status. The status check could not be reached.",
          }));
        }
      }
      if (stopped) return;
      if (next && isTerminalPhase(next.phase)) return;
      timer = setTimeout(poll, 2000);
    };

    timer = setTimeout(poll, 1200);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [taskId, terminal]);

  const colors = statusColor(view.phase);
  const label = rangeLabel(args.year, args.months);

  return (
    <div style={{ padding: 16, fontFamily: "system-ui", maxWidth: 720 }}>
      <h2 style={{ margin: "0 0 4px" }}>Sales Report Task</h2>
      {label && <div style={{ fontSize: 12, color: "#6b7280", marginBottom: 10 }}>{label}</div>}

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
          marginBottom: 8,
        }}
      >
        <span
          style={{
            padding: "3px 8px",
            borderRadius: 4,
            fontSize: 12,
            fontWeight: 600,
            backgroundColor: colors.background,
            color: colors.color,
          }}
        >
          {view.label}
        </span>
        {view.reportStatus && (
          <span style={{ fontSize: 11, color: "#6b7280" }}>status: {view.reportStatus}</span>
        )}
        {view.workflowStatus && (
          <span style={{ fontSize: 11, color: "#6b7280" }}>workflow: {view.workflowStatus}</span>
        )}
      </div>

      {view.detail && (
        <div style={{ fontSize: 13, color: "#374151", marginBottom: 8 }}>{view.detail}</div>
      )}

      {connectionError && (
        <div style={{ fontSize: 13, color: "#991b1b", marginBottom: 8 }}>{connectionError}</div>
      )}

      {view.taskId && (
        <div style={{ fontSize: 11, color: "#6b7280", marginBottom: 8 }}>
          Task / report ID: {view.taskId}
        </div>
      )}

      {view.phase === "input_required" && (
        <div
          style={{
            marginTop: 10,
            padding: 10,
            backgroundColor: "#fffbeb",
            border: "1px solid #fde68a",
            borderRadius: 6,
            fontSize: 12,
            color: "#92400e",
          }}
        >
          Only the person who started this report can confirm it, using the confirmation form
          from the client. The widget does not submit the answer.
        </div>
      )}

      {view.summary && (
        <SummaryCard
          summary={view.summary}
          compact={view.phase === "awaiting_approval" || view.phase === "working"}
        />
      )}
    </div>
  );
};
