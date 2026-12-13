import express from "express";
import cookieParser from "cookie-parser";
import { corsMiddleware } from "./middleware/cors.js";

export function createServer(config) {
  const app = express();
  // Behind a proxy (prod), req.ip should be the client, for rate limiting.
  app.set("trust proxy", config.TRUST_PROXY ?? false);

  //middlewares
  app.use(corsMiddleware(config.CORS_ORIGINS));
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());

  app.get("/", (req, res) => {
    res.send("hello from api server");
  });

  return app;
}
