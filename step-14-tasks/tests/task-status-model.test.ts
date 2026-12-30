import { describe, it, expect } from "vitest";
import {
  deriveReportStatusView,
  deriveTaskStatusView,
  isTerminalPhase,
  parseReportStatusResult,
  parseToolResult,
} from "../widgets/task-status-model";

const summary = {
  reportId: "report-1",
  year: 2024,
  months: 18,
  startDate: "2023-07-01",
  endDate: "2024-12-31",
  currency: "USD",
  totalRevenue: 1250.5,
  totalUnits: 25,
  monthly: [{ month: "2024-12", revenue: 1250.5, units: 25 }],
  topProducts: [{ name: "Widget", revenue: 1250.5, units: 25 }],
  topCustomers: [{ name: "Acme", revenue: 1250.5, units: 25 }],
  productCount: 1,
  customerCount: 1,
};

function reportStatus(structuredContent: Record<string, unknown>) {
  return { content: [{ type: "text", text: JSON.stringify(structuredContent) }], structuredContent };
}

describe("TaskStatus widget model", () => {
  it("derives a running task from a Task handle", () => {
    const view = deriveTaskStatusView(
      parseToolResult({
        resultType: "task",
        taskId: "run-1",
        status: "working",
        statusMessage: "Reading orders (page 1)",
        ttlMs: 1000,
        pollIntervalMs: 1000,
      })
    );
    expect(view.phase).toBe("working");
    expect(view.label).toBe("Reading orders (page 1)");
    expect(view.taskId).toBe("run-1");
    expect(view.summary).toBeNull();
  });

  it("shows input_required without offering a way to submit the answer", () => {
    const view = deriveTaskStatusView(
      parseToolResult({ resultType: "task", taskId: "run-1", status: "input_required" })
    );
    expect(view.phase).toBe("input_required");
    expect(view.label).toBe("Waiting for your confirmation");
    expect(view.detail).toMatch(/widget cannot submit|does not submit/i);
  });

  it("derives a published summary from a completed call result and a nested Task result", () => {
    const direct = deriveTaskStatusView(
      parseToolResult({
        content: [{ type: "text", text: "Sales report published." }],
        structuredContent: { status: "published", ...summary },
      })
    );
    expect(direct.phase).toBe("published");
    expect(direct.summary?.totalRevenue).toBe(1250.5);
    expect(direct.summary?.months).toBe(18);

    const nested = deriveTaskStatusView(
      parseToolResult({
        resultType: "complete",
        taskId: "run-1",
        status: "completed",
        result: {
          resultType: "complete",
          content: [{ type: "text", text: "Sales report published." }],
          structuredContent: { status: "published", ...summary },
        },
      })
    );
    expect(nested.phase).toBe("published");
    expect(nested.summary?.reportId).toBe("report-1");
  });

  it("maps report statuses from get_report_status to honest phases", () => {
    const confirmed = deriveReportStatusView(
      parseReportStatusResult(
        reportStatus({ runId: "run-1", status: "running", currentStep: "awaiting_confirmation" })
      ),
      "run-1"
    );
    expect(confirmed.phase).toBe("input_required");

    const reading = deriveReportStatusView(
      parseReportStatusResult(
        reportStatus({ runId: "run-1", status: "running", currentStep: "read_orders_page_3" })
      ),
      "run-1"
    );
    expect(reading.phase).toBe("working");
    expect(reading.label).toBe("Reading orders (page 3)");

    const approval = deriveReportStatusView(
      parseReportStatusResult(
        reportStatus({ runId: "run-1", status: "awaiting_approval", currentStep: "awaiting_approval" })
      ),
      "run-1"
    );
    expect(approval.phase).toBe("awaiting_approval");

    const published = deriveReportStatusView(
      parseReportStatusResult(
        reportStatus({ runId: "run-1", status: "published", currentStep: "published", summary })
      ),
      "run-1"
    );
    expect(published.phase).toBe("published");
    expect(published.summary?.year).toBe(2024);
  });

  it("maps cancelled, refused, expired and failed report statuses", () => {
    const cancelled = deriveReportStatusView(
      parseReportStatusResult(
        reportStatus({
          runId: "run-1",
          status: "refused",
          currentStep: "cancelled",
          reason: "Report cancelled by the user.",
        })
      ),
      "run-1"
    );
    expect(cancelled.phase).toBe("cancelled");
    expect(cancelled.detail).toContain("cancelled by the user");

    const refused = deriveReportStatusView(
      parseReportStatusResult(
        reportStatus({ runId: "run-1", status: "refused", reason: "Declined." })
      ),
      "run-1"
    );
    expect(refused.phase).toBe("refused");

    const expired = deriveReportStatusView(
      parseReportStatusResult(
        reportStatus({ runId: "run-1", status: "expired", currentStep: "expired" })
      ),
      "run-1"
    );
    expect(expired.phase).toBe("expired");

    const failed = deriveReportStatusView(
      parseReportStatusResult(
        reportStatus({
          runId: "run-1",
          status: "failed",
          currentStep: "failed",
          error: { message: "Workflow failed." },
        })
      ),
      "run-1"
    );
    expect(failed.phase).toBe("failed");
    expect(failed.detail).toBe("Workflow failed.");
  });

  it("keeps starting while get_report_status does not find the report yet", () => {
    const view = deriveReportStatusView(
      parseReportStatusResult({
        isError: true,
        content: [{ type: "text", text: "Report not found" }],
      }),
      "run-1"
    );
    expect(view.phase).toBe("starting");
    expect(view.taskId).toBe("run-1");
    expect(view.detail).toContain("Report not found");
  });

  it("treats only final phases as terminal", () => {
    for (const phase of ["published", "refused", "expired", "failed", "cancelled"] as const) {
      expect(isTerminalPhase(phase)).toBe(true);
    }
    for (const phase of ["waiting", "starting", "working", "input_required", "awaiting_approval"] as const) {
      expect(isTerminalPhase(phase)).toBe(false);
    }
  });
});
