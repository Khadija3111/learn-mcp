import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";

interface SalesData {
  label: string;
  value: number;
}

// Read the first text block from a tool result.
function resultText(result: { content?: Array<{ type: string; text?: string }> }): string {
  const first = result.content?.[0];
  return first && first.type === "text" && first.text ? first.text : "";
}

// The tool returns { groupBy, data: [{ month|product|customer, total }] }.
// Accept an empty or malformed payload without throwing.
function parseSales(result: { content?: Array<{ type: string; text?: string }> }): SalesData[] {
  const payload = JSON.parse(resultText(result) || "{}");
  const rows: any[] = Array.isArray(payload)
    ? payload
    : payload && Array.isArray(payload.data)
      ? payload.data
      : [];
  return rows
    .filter((d) => d && typeof d === "object")
    .map((d) => ({
      label: String(d.month ?? d.product ?? d.customer ?? d.label ?? ""),
      value: Number(d.total ?? d.value ?? 0) || 0,
    }));
}

export const SalesChart: React.FC = () => {
  const [data, setData] = React.useState<SalesData[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [filters, setFilters] = React.useState({ groupBy: "month", dateFrom: "", dateTo: "" });
  const appRef = React.useRef<App | null>(null);

  const total = data.reduce((acc, d) => acc + (Number.isFinite(d.value) ? d.value : 0), 0);

  React.useEffect(() => {
    const extApp = new App({ name: "SalesChart", version: "1.0.0" });
    appRef.current = extApp;

    extApp.ontoolresult = (result) => {
      try {
        setData(parseSales(result));
        setError(null);
      } catch {
        setError("Failed to parse sales data");
      }
      setLoading(false);
    };

    extApp.connect().catch(() => {
      setError("Failed to connect to host");
      setLoading(false);
    });
  }, []);

  const applyFilters = async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await appRef.current?.callServerTool({
        name: "get_sales_summary",
        arguments: {
          groupBy: filters.groupBy,
          dateFrom: filters.dateFrom || undefined,
          dateTo: filters.dateTo || undefined,
        },
      });
      if (result) {
        setData(parseSales(result));
      }
    } catch {
      setError("Failed to load sales chart");
    }
    setLoading(false);
  };

  const maxValue = Math.max(1, ...data.map((d) => d.value));

  return (
    <div style={{ padding: 16, fontFamily: "system-ui" }}>
      <h2>Sales Chart</h2>
      <div style={{ marginBottom: 16, gap: 8, display: "flex" }}>
        <label style={{ fontSize: 12 }}>Group by</label>
        <select
          value={filters.groupBy}
          onChange={(e) => setFilters({ ...filters, groupBy: e.target.value })}
          style={{ padding: 4 }}
        >
          <option value="month">Month</option>
          <option value="product">Product</option>
          <option value="customer">Customer</option>
        </select>
        <label style={{ fontSize: 12 }}>From</label>
        <input
          type="date"
          value={filters.dateFrom}
          onChange={(e) => setFilters({ ...filters, dateFrom: e.target.value })}
          style={{ padding: 4 }}
        />
        <label style={{ fontSize: 12 }}>To</label>
        <input
          type="date"
          value={filters.dateTo}
          onChange={(e) => setFilters({ ...filters, dateTo: e.target.value })}
          style={{ padding: 4 }}
        />
        <button onClick={applyFilters} disabled={loading} style={{ padding: "6px 12px" }}>
          {loading ? "Loading..." : "Apply"}
        </button>
      </div>
      {loading && data.length === 0 && <div style={{ marginBottom: 12 }}>Loading sales data...</div>}
      {error && <div style={{ color: "red", marginBottom: 12 }}>{error}</div>}
      {!loading && !error && data.length === 0 && (
        <div style={{ marginBottom: 12 }}>No sales data for this selection.</div>
      )}
      {data.length > 0 && (
        <svg width="500" height="300" style={{ border: "1px solid #ddd" }}>
          <rect x="50" y="40" width="420" height="220" fill="#ffffff" />
          <line x1="50" y1="260" x2="470" y2="260" stroke="#333" />
          {data.slice(0, 10).map((d, i) => {
            const x = 60 + i * 40;
            const barHeight = maxValue > 0 ? (d.value / maxValue) * 180 : 0;
            return (
              <g key={`${d.label}-${i}`}>
                <rect x={x} y={260 - barHeight} width={30} height={barHeight} fill="#3b82f6" />
                <text x={x + 15} y={275} textAnchor="middle" fontSize={10}>
                  {d.label.length > 6 ? d.label.slice(0, 6) : d.label}
                </text>
                <text x={x + 15} y={250 - barHeight} textAnchor="middle" fontSize={10} fill="#3b82f6">
                  {d.value.toFixed(0)}
                </text>
              </g>
            );
          })}
          <text x="250" y="295" textAnchor="middle" fontSize={12}>
            Total: ${total.toFixed(2)}
          </text>
        </svg>
      )}
    </div>
  );
};

// Mounting is done by sales-chart-entry.tsx (the Vite entry point).
