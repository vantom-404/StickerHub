import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./theme.css";

// Standalone entry: our own QueryClient (the host SDK's shared one is gone)
// and a plain `<div id="root">` mount point. The outer `stickerhub-root`
// div carries the safe-area / viewport rules in theme.css that the host
// styles used to provide.
// No retries for "must log in" failures: a logged-out query would otherwise
// retry 3x and show the same error toast once per attempt.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (failureCount, error) =>
        error instanceof Error && error.message === "يجب تسجيل الدخول أولاً"
          ? false
          : failureCount < 3,
    },
  },
});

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

// M-10: offline app shell via a minimal service worker. Registration is
// best-effort — a failure (e.g. non-HTTPS preview) must never break the app.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {
    // Offline support unavailable; the app works online as before.
  });
}
