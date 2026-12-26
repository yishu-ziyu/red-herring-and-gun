import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type ProxyOptions } from "vite";

/**
 * Vite is the frontend only; /api goes to Express. Start both with `npm run dev` (see scripts/dev.mjs).
 * Share pages: `vite preview` asks Express for them like nginx does, because it adds the title and summary
 * that chat apps show; the dev server just serves the app.
 */
function apiProxy(mode: string): ProxyOptions {
  const env = loadEnv(mode, process.cwd(), "");
  const target = (env.API_ORIGIN || process.env.API_ORIGIN || "http://127.0.0.1:3000").replace(/\/$/, "");
  const proxy: ProxyOptions = {
    target,
    changeOrigin: true,
    timeout: 0,
    proxyTimeout: 0,
    configure(proxyServer) {
      proxyServer.on("proxyRes", (proxyRes) => {
        const contentType = String(proxyRes.headers["content-type"] || "");
        if (contentType.includes("text/event-stream")) {
          proxyRes.headers["cache-control"] = "no-cache, no-transform";
          proxyRes.headers["x-accel-buffering"] = "no";
        }
      });
    },
  };
  return proxy;
}

export default defineConfig(({ mode }) => {
  const proxy = apiProxy(mode);
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        "@": path.resolve(import.meta.dirname, "src"),
        "@shared": path.resolve(import.meta.dirname, "shared"),
      },
    },
    server: { proxy: { "/api": proxy } },
    preview: { proxy: { "/api": { ...proxy }, "/s/": { ...proxy } } },
  };
});
