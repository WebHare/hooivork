import "./legacystorage.ts";
import "./browsermenu.ts";
import "./copywithoutcolors.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { enablePhoneLayout } from "./narrow.ts";
import "./app.css";

enablePhoneLayout();

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
