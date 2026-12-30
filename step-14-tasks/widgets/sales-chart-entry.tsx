import React from "react";
import { createRoot } from "react-dom/client";
import { SalesChart } from "./SalesChart";

const app = createRoot(document.getElementById("root")!);
app.render(<SalesChart />);