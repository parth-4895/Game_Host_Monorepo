import express from "express";
import cookieParser from "cookie-parser";

export function createServer(deps) {
  const app = express();

  //middlewares
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());

  app.get("/", (req, res) => {
    res.send("hello from api server");
  });

  return app;
}
