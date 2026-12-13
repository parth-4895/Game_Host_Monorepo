import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  root: "client",
  define: { "process.env.NODE_ENV": JSON.stringify(mode) },
  server: { port: Number(process.env.PORT ?? 4210), strictPort: true },
  build: { outDir: "../dist", emptyOutDir: true, target: "es2022" },
}));
