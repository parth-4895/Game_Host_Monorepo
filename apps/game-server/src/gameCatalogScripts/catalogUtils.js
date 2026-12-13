import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { AppError, Errors } from "@game-portal/errors";

const __dirName = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirName, "../../../..");

// GAMES_DIR resolved against repo root (default: <repo>/.games-dist)
export const GAMES_DIR = process.env.GAMES_DIR
  ? path.resolve(REPO_ROOT, process.env.GAMES_DIR)
  : path.resolve(REPO_ROOT, ".games-dist");

export const CATALOG_FILE = process.env.CATALOG_FILE
  ? path.resolve(REPO_ROOT, process.env.CATALOG_FILE)
  : path.resolve(__dirName, "../generated/catalog.json");

export function loadCatalog(catalogFile = CATALOG_FILE) {
  if (!fs.existsSync(catalogFile)) {
    throw new AppError(Errors.CATALOG_MISSING, { catalogFile });
  }
  return JSON.parse(fs.readFileSync(catalogFile, "utf-8"));
}

export class CatalogUtils {
  constructor(catalog) {
    this.catalog = catalog;
  }
  async getGame(gameId) {
    const game = this.catalog[gameId];
    if (!game) {
      throw new AppError(Errors.GAME_NOT_FOUND, { gameId });
    }
    if (game.status === "DISABLED") {
      throw new AppError(Errors.GAME_DISABLED, { gameId });
    }
    return game;
  }
}
