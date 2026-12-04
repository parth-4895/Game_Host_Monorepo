import { compareGameVersions } from "game-plugin-sdk/ManifestSchema.js";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { manifestSchema } from "./ManifestSchema.js";
import { CATALOG_FILE, GAMES_DIR } from "./catalogUtils.js";
import { AppError, Errors, toAppError } from "@game-portal/errors";
import { getLogger, initLogging } from "@game-portal/observability";

const log = getLogger("catalog");

const CONSTANTS = {
  enabled: "ENABLED",
  Max_MANIFEST_FILE_SIZE: 16384, // 16 KB
  SERVER_ENTRY: "server/index.js",
};
// only these run in the game worker and need the server side code
const WORKER_EXECUTION_MODELS = new Set(["sync_state", "sync_tick", "async"]);

// symlinked folders count too: a game can live in its own app folder and be linked into games/
// (eg. games/flappy-duel -> ../../flappy-duel/backend)
const subFolders = (dir) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((dirent) => dirent.isDirectory() || (dirent.isSymbolicLink() && fs.statSync(path.join(dir, dirent.name), { throwIfNoEntry: false })?.isDirectory()))
    .map((dirent) => dirent.name);


function readManifest(versionDir, versionFolder) {
  const manifestPath = path.join(versionDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new AppError(Errors.MANIFEST_MISSING, { versionDir });
  }
  if (fs.statSync(manifestPath).size > CONSTANTS.Max_MANIFEST_FILE_SIZE) {
    throw new AppError(Errors.MANIFEST_TOO_LARGE, { versionDir, maxBytes: CONSTANTS.Max_MANIFEST_FILE_SIZE });
  }
  const result = manifestSchema.safeParse(
    JSON.parse(fs.readFileSync(manifestPath, "utf-8")),
  );
  if (!result.success) {
    throw new AppError(Errors.MANIFEST_INVALID, {
      versionDir,
      issues: result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
    });
  }
  const manifest = result.data;
  if (manifest.version !== versionFolder) {
    throw new AppError(Errors.MANIFEST_VERSION_MISMATCH, { versionDir, manifestVersion: manifest.version });
  }
  if (
    WORKER_EXECUTION_MODELS.has(manifest.executionModel) &&
    !fs.existsSync(path.join(versionDir, CONSTANTS.SERVER_ENTRY))
  ) {
    throw new AppError(Errors.SERVER_ENTRY_MISSING, { versionDir, expected: CONSTANTS.SERVER_ENTRY });
  }
  return manifest;
}

export function buildCatalog(gamesDir = GAMES_DIR) {
  log.info({ gamesDir }, "catalog build started");
  if (!fs.existsSync(gamesDir)) {
    throw new AppError(Errors.CATALOG_MISSING, { gamesDir, reason: "GAMES_DIR does not exist" });
  }
  const catalog = {};

  for (const gameFolder of subFolders(gamesDir)) {
    const versions = {};
    for (const versionFolder of subFolders(path.join(gamesDir, gameFolder))) {
      try {
        const manifest = readManifest(
          path.join(gamesDir, gameFolder, versionFolder),
          versionFolder,
        );
        versions[manifest.version] = {
          // relative to the games dir so the catalog works on every machine
          serverEntry: path.posix.join(gameFolder, versionFolder, CONSTANTS.SERVER_ENTRY),
          manifest,
        };
      } catch (err) {
        log.fail(toAppError(err, Errors.MANIFEST_INVALID), "skipping game version", { game: `${gameFolder}/${versionFolder}` }, "warn");
      }
    }

    const sorted = Object.keys(versions).sort(compareGameVersions);
    if (!sorted.length) {
      log.warn({ game: gameFolder }, "no valid version, game left out of the catalog");
      continue;
    }
    const latest = versions[sorted.at(-1)].manifest;
    for (const version of sorted) {
      if (versions[version].manifest.gameId !== latest.gameId) {
        log.fail(new AppError(Errors.MANIFEST_VERSION_MISMATCH, { game: `${gameFolder}/${version}`, reason: "gameId differs from the latest version" }), "skipping game version", {}, "warn");
        delete versions[version];
      }
    }
    if (catalog[latest.gameId]) {
      log.fail(new AppError(Errors.GAME_ID_DUPLICATE, { game: gameFolder, gameId: latest.gameId }), "skipping game", {}, "warn");
      continue;
    }

    catalog[latest.gameId] = {
      folderName: gameFolder,
      status: CONSTANTS.enabled,
      displayName: latest.displayName,
      executionModel: latest.executionModel,
      minPlayers: latest.playerConfig.minPlayers,
      maxPlayers: latest.playerConfig.maxPlayers,
      latestVersion: latest.version,
      versions,
    };
    //we will have the db query here

    log.info({ gameId: latest.gameId, displayName: latest.displayName, versions: sorted }, "game added");
  }
  if (Object.keys(catalog).length === 0) {
    throw new AppError(Errors.CATALOG_MISSING, { gamesDir, reason: `No valid games found in ${gamesDir}` });
  }
  return catalog;
}

export function writeCatalog(catalog, outputFile = CATALOG_FILE) {
  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  fs.writeFileSync(outputFile, JSON.stringify(catalog, null, 2));
  log.info({ outputFile, games: Object.keys(catalog).length }, "catalog written");
}

// node buildCatalog.js [gamesDir] [outputFile]
if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  initLogging({ service: "build-catalog", watch: false });
  const [gamesDir, outputFile] = process.argv.slice(2);
  writeCatalog(
    buildCatalog(gamesDir ? path.resolve(gamesDir) : GAMES_DIR),
    outputFile ? path.resolve(outputFile) : CATALOG_FILE,
  );
}
