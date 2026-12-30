export type TaskPhase =
  | "waiting"
  | "starting"
  | "working"
  | "input_required"
  | "awaiting_approval"
  | "published"
  | "refused"
  | "expired"
  | "failed"
  | "cancelled";

export interface ReportSummaryView {
  reportId: string;
  year: number;
  months?: number;
  startDate?: string;
  endDate?: string;
  currency: string;
  totalRevenue: number;
  totalUnits: number;
  monthly: Array<{ month: string; revenue: number; units: number }>;
  topProducts: Array<{ name: string; revenue: number; units: number }>;
  topCustomers: Array<{ name: string; revenue: number; units: number }>;
  productCount: number;
  customerCount: number;
}

export interface TaskStatusView {
  phase: TaskPhase;
  label: string;
  detail: string;
  taskId: string | null;
  summary: ReportSummaryView | null;
  reportStatus: string | null;
  currentStep: string | null;
  workflowStatus: string | null;
}

export interface ParsedToolResult {
  taskId: string | null;
  taskStatus: string | null;
  statusMessage: string | null;
  reportId: string | null;
  reportStatus: string | null;
  currentStep: string | null;
  workflowStatus: string | null;
  isError: boolean;
  error: string | null;
  reason: string | null;
  cancelled: boolean;
  summary: ReportSummaryView | null;
}

export interface ParsedReportStatus {
  found: boolean;
  error: string | null;
  reportId: string | null;
  status: string | null;
  currentStep: string | null;
  workflowStatus: string | null;
  errorMessage: string | null;
  reason: string | null;
  finished: boolean;
  summary: ReportSummaryView | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pickString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) return value;
  }
  return null;
}

function pickNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function resultText(result: unknown): string {
  if (!isRecord(result) || !Array.isArray(result.content)) return "";
  const first = result.content.find((item) => isRecord(item) && item.type === "text");
  return isRecord(first) && typeof first.text === "string" ? first.text : "";
}

function parseSummaryValue(value: unknown): ReportSummaryView | null {
  if (!isRecord(value)) return null;
  if (value.totalRevenue == null && !Array.isArray(value.monthly)) return null;
  const monthlyRaw = Array.isArray(value.monthly) ? value.monthly : [];
  const productsRaw = Array.isArray(value.topProducts)
    ? value.topProducts
    : Array.isArray(value.products)
      ? value.products
      : [];
  const customersRaw = Array.isArray(value.topCustomers)
    ? value.topCustomers
    : Array.isArray(value.customers)
      ? value.customers
      : [];
  return {
    reportId: pickString(value.reportId) ?? "",
    year: pickNumber(value.year),
    ...(value.months != null ? { months: pickNumber(value.months) } : {}),
    ...(typeof value.startDate === "string" ? { startDate: value.startDate } : {}),
    ...(typeof value.endDate === "string" ? { endDate: value.endDate } : {}),
    currency: pickString(value.currency) ?? "USD",
    totalRevenue: pickNumber(value.totalRevenue),
    totalUnits: pickNumber(value.totalUnits),
    monthly: monthlyRaw.filter(isRecord).map((row) => ({
      month: String(row.month ?? ""),
      revenue: pickNumber(row.revenue),
      units: pickNumber(row.units),
    })),
    topProducts: productsRaw.filter(isRecord).map((row) => ({
      name: String(row.name ?? ""),
      revenue: pickNumber(row.revenue),
      units: pickNumber(row.units),
    })),
    topCustomers: customersRaw.filter(isRecord).map((row) => ({
      name: String(row.name ?? ""),
      revenue: pickNumber(row.revenue),
      units: pickNumber(row.units),
    })),
    productCount: pickNumber(value.productCount, productsRaw.length),
    customerCount: pickNumber(value.customerCount, customersRaw.length),
  };
}

function summaryFromRecord(value: Record<string, unknown>): ReportSummaryView | null {
  if (isRecord(value.summary)) {
    const nested = parseSummaryValue(value.summary);
    if (nested) return nested;
  }
  return parseSummaryValue(value);
}

function errorFromRecord(value: Record<string, unknown>): string | null {
  if (isRecord(value.error)) {
    return pickString(value.error.message, value.error.reason);
  }
  return pickString(value.error, value.reason, value.message);
}

export function parseToolResult(result: unknown): ParsedToolResult {
  const root = isRecord(result) ? result : {};
  const structured = isRecord(root.structuredContent) ? root.structuredContent : null;
  const nestedResult = isRecord(root.result) ? root.result : null;
  const nestedStructured =
    nestedResult && isRecord(nestedResult.structuredContent)
      ? nestedResult.structuredContent
      : null;
  const taskObject = isRecord(root.task) ? root.task : null;
  const summary =
    (structured && summaryFromRecord(structured)) ??
    (nestedStructured && summaryFromRecord(nestedStructured)) ??
    (nestedResult && summaryFromRecord(nestedResult)) ??
    summaryFromRecord(root);

  const taskId = pickString(
    root.taskId,
    structured?.taskId,
    nestedResult?.taskId,
    nestedStructured?.taskId,
    taskObject?.taskId
  );
  const taskStatus =
    root.resultType === "task"
      ? pickString(root.status)
      : pickString(root.taskStatus, taskObject?.status);
  const reportId = pickString(
    structured?.reportId,
    structured?.runId,
    nestedStructured?.reportId,
    nestedStructured?.runId,
    summary?.reportId
  );
  const isError = root.isError === true;
  const error = isError
    ? pickString(
        errorFromRecord(root),
        errorFromRecord(structured ?? {}),
        resultText(root),
        resultText(nestedResult),
        "The report request failed."
      )
    : pickString(errorFromRecord(root), errorFromRecord(structured ?? {}));
  const reason = pickString(
    structured?.reason,
    structured?.refusal_reason,
    nestedStructured?.reason,
    nestedStructured?.refusal_reason,
    root.reason
  );
  const reportStatus = pickString(
    structured?.status,
    nestedStructured?.status,
    root.reportStatus
  );
  const currentStep = pickString(
    structured?.currentStep,
    structured?.current_step,
    nestedStructured?.currentStep,
    nestedStructured?.current_step
  );
  const workflowStatus = pickString(
    structured?.workflowStatus,
    nestedStructured?.workflowStatus,
    root.workflowStatus
  );

  return {
    taskId,
    taskStatus,
    statusMessage: pickString(root.statusMessage, structured?.statusMessage, taskObject?.statusMessage),
    reportId,
    reportStatus,
    currentStep,
    workflowStatus,
    isError,
    error,
    reason,
    cancelled: root.cancelled === true || taskStatus === "cancelled",
    summary,
  };
}

function parseReportStatusPayload(payload: unknown): ParsedReportStatus {
  if (!isRecord(payload)) {
    return {
      found: false,
      error: "Report status response was not an object.",
      reportId: null,
      status: null,
      currentStep: null,
      workflowStatus: null,
      errorMessage: null,
      reason: null,
      finished: false,
      summary: null,
    };
  }
  const summary = summaryFromRecord(payload);
  const reportId = pickString(payload.reportId, payload.runId, summary?.reportId);
  const status = pickString(payload.status);
  const currentStep = pickString(payload.currentStep, payload.current_step);
  const errorMessage = pickString(
    isRecord(payload.error) ? payload.error.message : payload.error
  );
  const reason = pickString(payload.reason, payload.refusal_reason);
  const finished =
    typeof payload.finished === "boolean"
      ? payload.finished
      : status !== null && ["published", "refused", "expired", "failed"].includes(status);
  return {
    found: Boolean(reportId || status),
    error: null,
    reportId,
    status,
    currentStep,
    workflowStatus: pickString(payload.workflowStatus),
    errorMessage,
    reason,
    finished,
    summary,
  };
}

export function parseReportStatusResult(result: unknown): ParsedReportStatus {
  const root = isRecord(result) ? result : {};
  const structured = isRecord(root.structuredContent) ? root.structuredContent : null;
  if (structured) {
    const parsed = parseReportStatusPayload(structured);
    if (root.isError === true) {
      return { ...parsed, found: false, error: pickString(resultText(root), parsed.errorMessage) ?? "Report not found." };
    }
    if (parsed.found) return parsed;
  }
  const text = resultText(root);
  if (text) {
    try {
      const parsed = parseReportStatusPayload(JSON.parse(text));
      if (root.isError === true) {
        return { ...parsed, found: false, error: pickString(parsed.errorMessage, text) ?? "Report not found." };
      }
      if (parsed.found) return parsed;
    } catch {
      // fall through to text error
    }
  }
  return {
    found: false,
    error: root.isError === true ? text || "Report not found." : null,
    reportId: null,
    status: null,
    currentStep: null,
    workflowStatus: null,
    errorMessage: null,
    reason: null,
    finished: false,
    summary: null,
  };
}

export function isTerminalPhase(phase: TaskPhase): boolean {
  return ["published", "refused", "expired", "failed", "cancelled"].includes(phase);
}

function publishedView(
  summary: ReportSummaryView | null,
  extra: Partial<TaskStatusView> = {}
): TaskStatusView {
  return {
    phase: "published",
    label: "Report published",
    detail: summary
      ? `Revenue ${summary.totalRevenue.toFixed(2)} ${summary.currency}, units ${summary.totalUnits}.`
      : "The report was published.",
    taskId: null,
    summary,
    reportStatus: "published",
    currentStep: "published",
    workflowStatus: null,
    ...extra,
  };
}

export function deriveTaskStatusView(parsed: ParsedToolResult): TaskStatusView {
  const base = {
    taskId: parsed.taskId,
    summary: parsed.summary,
    reportStatus: parsed.reportStatus,
    currentStep: parsed.currentStep,
    workflowStatus: parsed.workflowStatus,
  };
  if (parsed.isError) {
    return {
      ...base,
      phase: "failed",
      label: "Could not start report",
      detail: parsed.error ?? "The report request failed.",
    };
  }
  if (parsed.cancelled || parsed.taskStatus === "cancelled") {
    return {
      ...base,
      phase: "cancelled",
      label: "Report cancelled",
      detail: parsed.reason ?? "The report was cancelled.",
    };
  }
  if (parsed.taskStatus === "failed" || parsed.reportStatus === "failed") {
    return {
      ...base,
      phase: "failed",
      label: "Report failed",
      detail: parsed.error ?? parsed.reason ?? "The report failed.",
    };
  }
  if (parsed.summary && (parsed.reportStatus === "published" || parsed.taskStatus === "completed" || !parsed.taskId)) {
    return publishedView(parsed.summary, base);
  }
  if (parsed.reportStatus || parsed.currentStep) {
    return deriveReportStatusView({
      found: true,
      error: null,
      reportId: parsed.reportId ?? parsed.taskId,
      status: parsed.reportStatus,
      currentStep: parsed.currentStep,
      workflowStatus: parsed.workflowStatus,
      errorMessage: parsed.error,
      reason: parsed.reason,
      finished: false,
      summary: parsed.summary,
    }, parsed.taskId);
  }
  if (parsed.taskId) {
    if (parsed.taskStatus === "input_required") {
      return {
        ...base,
        phase: "input_required",
        label: "Waiting for your confirmation",
        detail:
          "Confirm or decline the long report in the form shown by your client. This widget cannot submit the confirmation.",
      };
    }
    if (parsed.taskStatus === "completed") {
      return {
        ...base,
        phase: "working",
        label: "Report task completed",
        detail: "Loading the finished report.",
      };
    }
    return {
      ...base,
      phase: parsed.statusMessage ? "working" : "starting",
      label: parsed.statusMessage ?? "Starting report",
      detail: `Task ${parsed.taskId} is running.`,
    };
  }
  return {
    ...base,
    phase: "waiting",
    label: "Sales report",
    detail: "Waiting for the report task to start.",
  };
}

export function deriveReportStatusView(
  parsed: ParsedReportStatus,
  fallbackTaskId: string | null = null
): TaskStatusView {
  const base = {
    taskId: parsed.reportId ?? fallbackTaskId,
    summary: parsed.summary,
    reportStatus: parsed.status,
    currentStep: parsed.currentStep,
    workflowStatus: parsed.workflowStatus,
  };
  if (!parsed.found) {
    return {
      ...base,
      phase: "starting",
      label: "Starting report",
      detail: parsed.error ?? "Waiting for the report to be created.",
    };
  }
  const status = parsed.status;
  const step = parsed.currentStep;
  if (status === "published" || step === "published") {
    return publishedView(parsed.summary, base);
  }
  if (step === "cancelled" || status === "cancelled") {
    return {
      ...base,
      phase: "cancelled",
      label: "Report cancelled",
      detail: parsed.reason ?? parsed.errorMessage ?? "The report was cancelled.",
    };
  }
  if (status === "refused") {
    return {
      ...base,
      phase: "refused",
      label: "Report refused",
      detail: parsed.reason ?? parsed.errorMessage ?? "The report was refused.",
    };
  }
  if (status === "expired" || step === "expired") {
    return {
      ...base,
      phase: "expired",
      label: "Report expired",
      detail: parsed.reason ?? "The report expired before it was approved.",
    };
  }
  if (status === "failed" || step === "failed") {
    return {
      ...base,
      phase: "failed",
      label: "Report failed",
      detail: parsed.errorMessage ?? parsed.reason ?? "The report failed.",
    };
  }
  if (step === "awaiting_confirmation") {
    return {
      ...base,
      phase: "input_required",
      label: "Waiting for your confirmation",
      detail:
        "Confirm or decline the long report in the form shown by your client. This widget cannot submit the confirmation.",
    };
  }
  if (step && step.startsWith("read_orders_page_")) {
    const page = step.slice("read_orders_page_".length);
    return {
      ...base,
      phase: "working",
      label: `Reading orders (page ${page})`,
      detail: "The report Workflow is reading orders in pages.",
    };
  }
  if (step === "initialize_report" || status === "queued") {
    return {
      ...base,
      phase: "starting",
      label: "Starting report",
      detail: "The report Workflow is initializing the report.",
    };
  }
  if (status === "awaiting_approval" || step === "awaiting_approval") {
    return {
      ...base,
      phase: "awaiting_approval",
      label: "Awaiting admin approval",
      detail:
        "The report is saved. A company admin must approve it with approve_report before it is published.",
    };
  }
  if (status === "running") {
    return {
      ...base,
      phase: "working",
      label: "Report in progress",
      detail: step ? `Current step: ${step}.` : "The report Workflow is running.",
    };
  }
  return {
    ...base,
    phase: "working",
    label: status ? `Report status: ${status}` : "Waiting for report status",
    detail: step ? `Current step: ${step}.` : "Waiting for the report status.",
  };
}
