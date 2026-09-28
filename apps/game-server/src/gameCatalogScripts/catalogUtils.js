import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirName = path.dirname(fileURLToPath(import.meta.url));

// games/<gameFolder>/<version>/{manifest.json, server/index.js}
export const GAMES_DIR =
  process.env.GAMES_DIR ?? path.resolve(__dirName, "../../games");
export const CATALOG_FILE =
  process.env.CATALOG_FILE ?? path.resolve(__dirName, "../generated/catalog.json");

export function loadCatalog(catalogFile = CATALOG_FILE) {
  if (!fs.existsSync(catalogFile)) {
    throw new Error(
      `[catalogUtils]: ${catalogFile} not found, run the build:catalog script first`,
    );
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
      throw new Error(
        "[catalogUtils]: either the game id is wrong or game is not present",
      );
    }
    if (game.status === "DISABLED") {
      throw new Error("[catalogUtils]:the game is disabled ");
    }
    return game;
  }
}
