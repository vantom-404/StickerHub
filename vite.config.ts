import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Standalone build: Vite serves/bundles the client/ directory and emits the
// static site to dist/ at the repo root (the directory a Cloudflare Worker
// with Static Assets — or Cloudflare Pages — serves as the site root).
export default defineConfig({
  root: "client",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "../dist",
    emptyOutDir: true,
  },
});
