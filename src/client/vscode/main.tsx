/* The entry point of the UI in a VS Code webview (built by vite.vscode.config.ts). transport.ts goes first: it
   installs the transport through the extension before anything talks to the backend */
import "./transport.ts";
import "./host.ts";
import "../browsermenu.ts";
import "../copywithoutcolors.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { WorkspaceView } from "./WorkspaceView.tsx";
import "../app.css";
import "./vscode.css";

createRoot(document.getElementById("root")!).render(<StrictMode><WorkspaceView /></StrictMode>);
