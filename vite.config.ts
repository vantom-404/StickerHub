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
    // H-7: split the vendor libraries out of the single app bundle so the
    // first paint does not re-download React/Query/Supabase on every deploy.
    // Route-level lazy() (Slice 2) splits the app code; this splits vendors.
    rollupOptions: {
      output: {
        manualChunks: (id) => {
          // v23: the shared crop tool (SoundMaker frame crop + Maker image
          // crop) is imported by BOTH lazy routes — give it its own chunk
          // so opening the sound maker does not drag in the whole Maker
          // chunk (and vice versa).
          if (id.includes("client/src/cropTool") || id.includes("client/src/cropMath")) {
            return "crop";
          }
          if (!id.includes("node_modules")) return undefined;
          if (
            /node_modules\/(react|react-dom|scheduler)\//.test(id) ||
            /node_modules\/@tanstack\//.test(id) ||
            /node_modules\/@supabase\//.test(id)
          ) {
            return "vendor";
          }
          return undefined;
        },
      },
    },
  },
});
