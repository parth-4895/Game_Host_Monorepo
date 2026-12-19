import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  root: "client",
  base: "./",
  // @parthgoyal123/console-sdk-shared checks process.env.NODE_ENV in browser bundles
  define: { "process.env.NODE_ENV": JSON.stringify(mode) },
  server: { host: "127.0.0.1", port: Number(process.env.PORT ?? 5173), strictPort: true },
  build: { outDir: "../dist", emptyOutDir: true, target: "es2022" },
}));
