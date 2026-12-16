export default ({ mode }) => ({
  root: "client",
  base: "./",
  define: { "process.env.NODE_ENV": JSON.stringify(mode) },
  server: { port: 4210, strictPort: true },
  build: { outDir: "../dist", emptyOutDir: true, target: "es2022" },
});
