import React from "react";
import { createRoot } from "react-dom/client";
import { TaskStatus } from "./TaskStatus";

const app = createRoot(document.getElementById("root")!);
app.render(<TaskStatus />);
