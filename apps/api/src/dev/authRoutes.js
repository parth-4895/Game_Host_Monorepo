import express from "express";
import { authController } from "./authController.js";

export function authRoutes(deps) {
  const authmiddleware = deps.authMiddleware;
  const router = express.Router();
  const { login, signup, verify } = authController(deps);
  router.post("/devs/login", login);
  router.post("/devs/signup", signup);
  router.post("/devs/verify", verify);
  router.get("/devs/checkRoute", (req, res) => {
    res.send("the route is working ");
  });
  return router;
}
