import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { manifestSchema } from "./ManifestSchema.js";
import { CATALOG_FILE, GAMES_DIR } from "./catalogUtils.js";

const CONSTANTS = {
  enabled: "ENABLED",
  Max_MANIFEST_FILE_SIZE: 2000, // default size can be chnanged acc to the final decisions
  SERVER_ENTRY: "server/index.js",
};
// only these run in the game worker and need the server side code
const WORKER_EXECUTION_MODELS = new Set(["sync_state", "sync_tick"]);

const subFolders = (dir) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((dirent) => dirent.isDirectory())
    .map((dirent) => dirent.name);

function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function readManifest(versionDir, versionFolder) {
  const manifestPath = path.join(versionDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error("manifest.json is missing");
  }
  if (fs.statSync(manifestPath).size > CONSTANTS.Max_MANIFEST_FILE_SIZE) {
    throw new Error("manifest is greater than the maximum size");
  }
  const result = manifestSchema.safeParse(
    JSON.parse(fs.readFileSync(manifestPath, "utf-8")),
  );
  if (!result.success) {
    throw new Error(`manifest failed the zod validation - ${result.error.message}`);
  }
  const manifest = result.data;
  if (manifest.version !== versionFolder) {
    throw new Error(
      `manifest version ${manifest.version} does not match the folder ${versionFolder}`,
    );
  }
  if (
    WORKER_EXECUTION_MODELS.has(manifest.executionModel) &&
    !fs.existsSync(path.join(versionDir, CONSTANTS.SERVER_ENTRY))
  ) {
    throw new Error(`${CONSTANTS.SERVER_ENTRY} is missing`);
  }
  return manifest;
}

export function buildCatalog(gamesDir = GAMES_DIR) {
  console.log("catlog build started");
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
        console.warn(`skipping ${gameFolder}/${versionFolder}: ${err.message}`);
      }
    }

    const sorted = Object.keys(versions).sort(compareVersions);
    if (!sorted.length) {
      console.warn(`the game is disabled, no valid version found - ${gameFolder}`);
      continue;
    }
    const latest = versions[sorted.at(-1)].manifest;
    for (const version of sorted) {
      if (versions[version].manifest.gameId !== latest.gameId) {
        console.warn(`skipping ${gameFolder}/${version}: gameId differs from the latest version`);
        delete versions[version];
      }
    }
    if (catalog[latest.gameId]) {
      console.warn(`skipping ${gameFolder}: gameId ${latest.gameId} already used`);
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

    console.log(`Verified & Synced: ${latest.displayName} (${latest.gameId})`);
  }
  return catalog;
}

export function writeCatalog(catalog, outputFile = CATALOG_FILE) {
  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  fs.writeFileSync(outputFile, JSON.stringify(catalog, null, 2));
  console.log(`V1 Build Complete. Saved to ${outputFile}`);
}

// node buildCatalog.js [gamesDir] [outputFile]
if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const [gamesDir, outputFile] = process.argv.slice(2);
  writeCatalog(
    buildCatalog(gamesDir ? path.resolve(gamesDir) : GAMES_DIR),
    outputFile ? path.resolve(outputFile) : CATALOG_FILE,
  );
}
