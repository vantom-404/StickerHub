import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./theme.css";

// Standalone entry: our own QueryClient (the host SDK's shared one is gone)
// and a plain `<div id="root">` mount point. The outer `stickerhub-root`
// div carries the safe-area / viewport rules in theme.css that the host
// styles used to provide.
const queryClient = new QueryClient();

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("missing root element");
}

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <div className="stickerhub-root">
        <App />
      </div>
    </QueryClientProvider>
  </StrictMode>,
);
