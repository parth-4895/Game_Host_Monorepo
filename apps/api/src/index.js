import { bootStrap } from "./bootStrap.js";
import { env } from "@game-portal/config";
import { createServer } from "./server.js";
import { mountRoutes } from "./router.js";
import { authMiddleware } from "./middleware/auth.js";

const config = {
  SUPABASE_URL: env.SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY: env.SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_SECRET_KEY: env.SUPABASE_SECRET_KEY,
  DATABASE_URL: env.DATABASE_URL,
  REDIS_URL: env.REDIS_URL,
  NODE_ENV: "DEVELOPMENT",
  PORT: 3000,
};

console.log(config);

async function main() {
  let deps = await bootStrap(config);
  const authAdapter = deps.authAdaptor;
  const authmiddleware = authMiddleware(authAdapter); // instantiate the middleware
  deps = { ...deps, authMiddleware: authmiddleware, NODE_ENV: config.NODE_ENV };

  const app = createServer(config);

  mountRoutes(app, deps);

  const httpServer = app.listen(config.PORT, () => {
    console.log(`"the server is running on the following port" ${config.PORT}`);
  });
}
main().catch((err) => {
  console.error("Fatal error during api startup:", err);
  process.exit(1);
});
