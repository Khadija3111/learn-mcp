import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";

interface Customer {
  customer_id: string;
  name: string;
  email: string;
}

interface Product {
  product_id: string;
  name: string;
  list_price: string;
}

interface OrderLine {
  product_id: string;
  quantity: number;
}

// Read the first text block from a tool result.
function resultText(result: { content?: Array<{ type: string; text?: string }> }): string {
  const first = result.content?.[0];
  return first && first.type === "text" && first.text ? first.text : "";
}

export const OrderForm: React.FC = () => {
  const [customers, setCustomers] = React.useState<Customer[]>([]);
  const [products, setProducts] = React.useState<Product[]>([]);
  const [selectedCustomer, setSelectedCustomer] = React.useState("");
  const [lines, setLines] = React.useState<OrderLine[]>([{ product_id: "", quantity: 1 }]);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [message, setMessage] = React.useState({ text: "", type: "success" | "error" | null } as {
    text: string;
    type: "success" | "error" | null;
  });
  const appRef = React.useRef<App | null>(null);

  React.useEffect(() => {
    const extApp = new App({ name: "OrderForm", version: "1.0.0" });
    appRef.current = extApp;

    extApp.ontoolresult = (result) => {
      const text = resultText(result);
      try {
        const data = JSON.parse(text || "{}");
        if (Array.isArray(data?.customers)) {
          setCustomers(data.customers);
        }
        if (Array.isArray(data?.products)) {
          setProducts(data.products);
        }
        // The host already delivers the show_order_form result here, so the
        // form can render even if the fallback callServerTool below is slow.
        if (Array.isArray(data?.customers) || Array.isArray(data?.products)) {
          setLoadError(null);
          setLoading(false);
        }
      } catch {
        // not JSON - this is likely create_order result
      }
      if (result.isError) {
        setMessage({ text: text || "Could not create order", type: "error" });
        setSubmitting(false);
      } else if (text.toLowerCase().includes("created")) {
        setMessage({ text, type: "success" });
        setSubmitting(false);
        setLines([{ product_id: "", quantity: 1 }]);
      }
    };

    (async () => {
      try {
        await extApp.connect();
        const initResult = await extApp.callServerTool({
          name: "show_order_form",
          arguments: {},
        });
        const data = JSON.parse(resultText(initResult) || "{}");
        setCustomers(Array.isArray(data?.customers) ? data.customers : []);
        setProducts(Array.isArray(data?.products) ? data.products : []);
        setLoadError(null);
      } catch {
        setLoadError("Could not load customers and products");
      }
      setLoading(false);
    })();
  }, []);

  const addLine = () => {
    if (lines.length < 20) {
      setLines([...lines, { product_id: "", quantity: 1 }]);
    }
  };

  const removeLine = (index: number) => {
    setLines(lines.filter((_, i) => i !== index));
  };

  const submit = async () => {
    setSubmitting(true);
    setMessage({ text: "", type: null });

    try {
      const result = await appRef.current?.callServerTool({
        name: "create_order",
        arguments: {
          customerId: selectedCustomer,
          items: lines.map((l) => ({ productId: l.product_id, quantity: l.quantity })),
        },
      });
      const text = result ? resultText(result) : "";
      if (result && !result.isError) {
        setMessage({ text, type: "success" });
        setLines([{ product_id: "", quantity: 1 }]);
      } else {
        setMessage({ text: text || "Could not create order", type: "error" });
      }
    } catch (e) {
      setMessage({ text: String(e), type: "error" });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ padding: 16, fontFamily: "system-ui", maxWidth: 500 }}>
      <h2>Create Order</h2>

      {loading && <div style={{ marginBottom: 12 }}>Loading customers and products...</div>}
      {loadError && <div style={{ color: "red", marginBottom: 12 }}>{loadError}</div>}
      {!loading && !loadError && (customers.length === 0 || products.length === 0) && (
        <div style={{ marginBottom: 12 }}>
          {customers.length === 0 && products.length === 0
            ? "No customers or products available for this company."
            : customers.length === 0
              ? "No customers available for this company."
              : "No products available for this company."}
        </div>
      )}

      <div style={{ marginBottom: 16 }}>
        <label style={{ fontWeight: "bold", display: "block", marginBottom: 4 }}>Customer</label>
        <select
          value={selectedCustomer}
          onChange={(e) => setSelectedCustomer(e.target.value)}
          style={{ width: "100%", padding: 6 }}
          disabled={loading || customers.length === 0}
        >
          <option value="">Select customer</option>
          {customers.map((c) => (
            <option key={c.customer_id} value={c.customer_id}>
              {c.name} ({c.email})
            </option>
          ))}
        </select>
      </div>

      <div style={{ marginBottom: 16 }}>
        <label style={{ fontWeight: "bold", display: "block", marginBottom: 4 }}>
          Products & Quantities (1-20 lines)
        </label>
        {lines.map((line, i) => (
          <div key={i} style={{ display: "flex", gap: 8, marginBottom: 8 }}>
            <select
              value={line.product_id}
              onChange={(e) => {
                const newLines = [...lines];
                newLines[i] = { ...newLines[i], product_id: e.target.value };
                setLines(newLines);
              }}
              style={{ flex: 1, padding: 4 }}
              disabled={loading || products.length === 0}
            >
              <option value="">Select product</option>
              {products.map((p) => (
                <option key={p.product_id} value={p.product_id}>
                  {p.name} - ${Number(p.list_price).toFixed(2)}
                </option>
              ))}
            </select>
            <input
              type="number"
              min="1"
              max="1000"
              value={line.quantity}
              onChange={(e) => {
                const newLines = [...lines];
                newLines[i] = { ...newLines[i], quantity: parseInt(e.target.value) || 1 };
                setLines(newLines);
              }}
              style={{ width: 60, padding: 4 }}
            />
            {lines.length > 1 && (
              <button onClick={() => removeLine(i)} style={{ padding: "4px 8px" }}>
                Remove
              </button>
            )}
          </div>
        ))}
        <button
          type="button"
          onClick={addLine}
          style={{ padding: "6px 12px" }}
          disabled={lines.length >= 20 || loading || products.length === 0}
        >
          Add Line
        </button>
      </div>

      <button
        onClick={submit}
        disabled={
          loading || submitting || !selectedCustomer || lines.some((l) => !l.product_id)
        }
        style={{
          width: "100%",
          padding: 10,
          backgroundColor: "#3b82f6",
          color: "white",
          border: "none",
          borderRadius: 4,
        }}
      >
        {submitting ? "Submitting..." : "Submit Order"}
      </button>

      {message.text && (
        <div
          style={{
            marginTop: 12,
            padding: 8,
            backgroundColor: message.type === "success" ? "#dcfce7" : "#fee2e2",
            color: message.type === "success" ? "#166534" : "#991b1b",
          }}
        >
          {message.text}
        </div>
      )}
    </div>
  );
};

// Mounting is done by order-form-entry.tsx (the Vite entry point).
