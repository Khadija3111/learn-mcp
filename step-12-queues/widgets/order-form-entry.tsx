import React from "react";
import { createRoot } from "react-dom/client";
import { OrderForm } from "./OrderForm";

const app = createRoot(document.getElementById("root")!);
app.render(<OrderForm />);