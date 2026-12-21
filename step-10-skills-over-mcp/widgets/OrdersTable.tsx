import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";

// Matches the rows returned by list_orders (one row per order).
interface OrderRow {
  order_id: string;
  order_date: string;
  customer_name: string;
  customer_email: string;
  total: number;
}

// Read the first text block from a tool result.
function resultText(result: { content?: Array<{ type: string; text?: string }> }): string {
  const first = result.content?.[0];
  return first && first.type === "text" && first.text ? first.text : "";
}

// Parse a list_orders payload without throwing on empty or malformed data.
function parseOrders(result: { content?: Array<{ type: string; text?: string }> }): {
  orders: OrderRow[];
  nextCursor: string | null;
} {
  const payload = JSON.parse(resultText(result) || "{}");
  const rows = payload && Array.isArray(payload.data) ? payload.data : [];
  const orders = rows
    .filter((r: any) => r && typeof r === "object")
    .map((r: any) => ({
      order_id: String(r.order_id ?? ""),
      order_date: String(r.order_date ?? ""),
      customer_name: String(r.customer_name ?? ""),
      customer_email: String(r.customer_email ?? ""),
      // total comes back as a numeric string from Postgres
      total: Number(r.total ?? 0) || 0,
    }));
  return { orders, nextCursor: payload?.nextCursor ? String(payload.nextCursor) : null };
}

export const OrdersTable: React.FC = () => {
  const [orders, setOrders] = React.useState<OrderRow[]>([]);
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [page, setPage] = React.useState(1);
  const [loading, setLoading] = React.useState(true);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const appRef = React.useRef<App | null>(null);

  const total = orders.reduce((acc, o) => acc + (Number.isFinite(o.total) ? o.total : 0), 0);

  React.useEffect(() => {
    const extApp = new App({ name: "OrdersTable", version: "1.0.0" });
    appRef.current = extApp;

    extApp.ontoolresult = (result) => {
      try {
        const { orders: rows, nextCursor } = parseOrders(result);
        setOrders(rows);
        setCursor(nextCursor);
        setError(null);
      } catch {
        setError("Failed to parse orders data");
      }
      setLoading(false);
    };

    extApp.connect().catch(() => {
      setError("Failed to connect to host");
      setLoading(false);
    });
  }, []);

  const loadMore = async () => {
    setLoadingMore(true);
    setError(null);
    try {
      const result = await appRef.current?.callServerTool({
        name: "list_orders",
        arguments: { cursor, limit: 20 },
      });
      if (result) {
        const { orders: rows, nextCursor } = parseOrders(result);
        setOrders((prev) => [...prev, ...rows]);
        setCursor(nextCursor);
        setPage((p) => p + 1);
      }
    } catch {
      setError("Failed to load more orders");
    }
    setLoadingMore(false);
  };

  return (
    <div style={{ padding: 16, fontFamily: "system-ui" }}>
      <h2>Orders Table</h2>
      {loading && <div style={{ marginBottom: 12 }}>Loading orders...</div>}
      {error && <div style={{ color: "red", marginBottom: 12 }}>{error}</div>}
      {!loading && !error && orders.length === 0 && (
        <div style={{ marginBottom: 12 }}>No orders found for this company.</div>
      )}
      {orders.length > 0 && (
        <table border={1} cellPadding={4}>
          <thead>
            <tr>
              <th>Order ID</th>
              <th>Date</th>
              <th>Customer</th>
              <th>Email</th>
              <th>Total</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((o, i) => (
              <tr key={`${o.order_id}-${i}`}>
                <td>{o.order_id}</td>
                <td>{o.order_date}</td>
                <td>{o.customer_name}</td>
                <td>{o.customer_email}</td>
                <td>${o.total.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div style={{ marginTop: 12 }}>
        <div>
          Total: ${total.toFixed(2)} | Page: {page}
        </div>
        {loadingMore ? (
          <span>Loading...</span>
        ) : (
          cursor && <button onClick={loadMore}>Next page</button>
        )}
      </div>
    </div>
  );
};

// Mounting is done by orders-table-entry.tsx (the Vite entry point).
