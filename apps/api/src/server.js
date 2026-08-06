import express from "express";

export function createServer(deps) {
  const app = express();

  //middlewares
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  app.get("/", (req, res) => {
    res.send("hello from api server");
  });

  return app;
}
