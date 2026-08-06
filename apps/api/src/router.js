import { Router } from "express";
import { authRoutes } from "./dev/authRoutes.js";

export function mountRoutes(apps, deps) {
  if (deps.NODE_ENV != "PRODUCTION") {
    apps.use("/api/auth", authRoutes(deps));
  }
}
