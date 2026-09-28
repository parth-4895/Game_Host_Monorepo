import { bootStrap } from "./bootStrap.js";
import { env } from "@game-portal/config";
import { createServer } from "./server.js";
import { mountRoutes } from "./router.js";
import { authMiddleware } from "./middleware/auth.js";
import { getLogger, initLogging } from "@game-portal/observability";

initLogging({ service: "api" });
const log = getLogger("api");

const config = {
  SUPABASE_URL: env.SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY: env.SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_SECRET_KEY: env.SUPABASE_SECRET_KEY,
  DATABASE_URL: env.DATABASE_URL,
  REDIS_URL: env.REDIS_URL,
  NODE_ENV: "DEVELOPMENT",
  PORT: 3000,
};

// never log the values: they hold the supabase secret key and the database password
log.info(
  { port: config.PORT, env: config.NODE_ENV, configured: Object.keys(config).filter((k) => config[k]) },
  "api starting",
);

async function main() {
  let deps = await bootStrap(config);
  const authAdapter = deps.authAdaptor;
  const authmiddleware = authMiddleware(authAdapter); // instantiate the middleware
  deps = { ...deps, authMiddleware: authmiddleware, NODE_ENV: config.NODE_ENV };

  const app = createServer(config);

  mountRoutes(app, deps);

  const httpServer = app.listen(config.PORT, () => {
    log.info({ port: config.PORT }, "api listening");
  });
}
main().catch((err) => {
  log.fail(err, "api could not start", {}, "fatal");
  process.exit(1);
});
