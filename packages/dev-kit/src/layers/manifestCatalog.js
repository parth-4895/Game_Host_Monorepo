import fs from "node:fs/promises";
import path from "node:path";
import { AppError, Errors } from "@game-portal/errors";
import { manifestSchema, THIRD_PARTY_MODELS, validateSubmissionManifest } from "game-plugin-sdk/ManifestSchema.js";
import { CatalogUtils } from "../../../../apps/game-server/src/gameCatalogScripts/catalogUtils.js";

/**
 * Load and validate manifest.json from either a game directory or a direct manifest file path.
 * API and game-server layers only require the manifest, never the game's server bundle source.
 */
export async function readManifestInput(manifestOrGameDir) {
  const resolved = await fs.realpath(manifestOrGameDir);
  const stat = await fs.stat(resolved);
  const manifestPath = stat.isDirectory() ? path.join(resolved, "manifest.json") : resolved;
  const raw = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(Errors.MANIFEST_INVALID, { manifestPath, issues: parsed.error.issues });
  }
  if (!THIRD_PARTY_MODELS.includes(parsed.data.executionModel)) {
    throw new AppError(Errors.DEVKIT_UNSUPPORTED_EXECUTION_MODEL, {
      manifestPath,
      executionModel: parsed.data.executionModel,
    });
  }
  const manifest = validateSubmissionManifest(raw);
  return {
    manifest,
    manifestPath,
    gameDir: stat.isDirectory() ? resolved : path.dirname(manifestPath),
  };
}

export function buildCatalogEntry(manifest, serverEntry = "server/index.js") {
  return {
    [manifest.gameId]: {
      latestVersion: manifest.version,
      status: "ENABLED",
      trustLevel: "trusted",
      displayName: manifest.displayName,
      executionModel: manifest.executionModel,
      minPlayers: manifest.playerConfig.minPlayers,
      maxPlayers: manifest.playerConfig.maxPlayers,
      versions: {
        [manifest.version]: { manifest, serverEntry },
      },
    },
  };
}

export function createCatalogFromManifest(manifest, serverEntry = "server/index.js") {
  return new CatalogUtils(buildCatalogEntry(manifest, serverEntry));
}
