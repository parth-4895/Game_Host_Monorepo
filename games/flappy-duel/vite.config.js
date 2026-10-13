// the game client (client/), loaded by the platform shell in an iframe
//   pnpm --filter flappy-duel client      -> http://localhost:4201/ (the shell's VITE_FLAPPY_URL)
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  root: "client",
  // packages/shared/constants.js reads process.env.NODE_ENV (ALLOWED_ORIGINS)
  define: { "process.env.NODE_ENV": JSON.stringify(mode) },
  server: { port: Number(process.env.FLAPPY_PORT ?? 4201), strictPort: true },
  build: { outDir: "../dist", emptyOutDir: true, target: "es2022" },
}));
