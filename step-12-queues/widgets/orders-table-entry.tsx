import React from "react";
import { createRoot } from "react-dom/client";
import { OrdersTable } from "./OrdersTable";

const app = createRoot(document.getElementById("root")!);
app.render(<OrdersTable />);