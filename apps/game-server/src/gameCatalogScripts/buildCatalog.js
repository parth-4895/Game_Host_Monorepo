import fs, { Dirent, stat } from "fs";
import path, { dirname } from "path";
import { json } from "stream/consumers";
import { fileURLToPath } from "url";
const __fileName = fileURLToPath(import.meta.url);
const __dirName = path.dirname(__fileName);

const GAMES_DIR = path.join(__dirName, "../src/games");
const OUTPUT_FILE = path.join(__dirName, "../src/generated/catalog.json");

const CONSTANTS = {
  enabled: "ENABLED",
  disabled: "DISABLED",
  Max_MANIFEST_FILE_SIZE: 2000, // default size can be chnanged acc to the final decisions
};
const ERRORS = {};

function buildCatalog() {
  console.log("catlog build started");
  const catalog = {};
  const gameFolders = fs
    .readdirSync(GAMES_DIR, { withFileTypes: true })
    .filter((Dirent) => Dirent.isDirectory())
    .map((Dirent) => Dirent.name);

  for (const gameFolder of gameFolders) {
    let status = CONSTANTS.enabled;
    const manifestPath = path.join(GAMES_DIR, gameFolder, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      status = CONSTANTS.disabled;
      console.warn(
        `the game is disabled check the directory of the manifest file- ${gameFolder}`,
      );
      continue;
    }
    try {
      // manifest size lookup
      const fileStatsCheck = fs.statSync(manifestPath);
      if (fileStatsCheck.size > CONSTANTS.Max_MANIFEST_FILE_SIZE) {
        status = CONSTANTS.disabled;
        console.warn(
          `the manifest size of the following game is greater than the maximum size: ${gameFolder}`,
        );
        continue;
      }
      const rawManifest = fs.readFileSync(manifestPath, "utf-8");
      const manifest = JSON.parse(rawManifest); // zod schema validation can be addded here
      if (!manifest) {
        status = CONSTANTS.disabled;
        console.warn(`"the manifest does not exist -" ${gameFolder}`);
        continue;
      }
      if (!manifest.gameId) {
        status = CONSTANTS.disabled;
        console.warn(
          `game id for the game ${gameFolder} is not there check the db and run the uuid generating script`,
        );
        continue;
      }
      if (status == CONSTANTS.enabled) {
        if (!manifest) {
          status = CONSTANTS.disabled;
          console.warn(
            `${gameFolder} failed the zod validation check the manifest`,
          );
          continue;
        }
        catalog[validManifest.gameId] = {
          folderName: folder.name,
          status:status,
          displayName: validManifest.displayName,
          executionModel: validManifest.executionModel,
          minPlayers: validManifest.playerConfig.minPlayers,
          maxPlayers: validManifest.playerConfig.maxPlayers,
          status: status,
          raw: validManifest,

        };
        //we will have the db query here

        console.log(
          `Verified & Synced: ${validManifest.displayName} (${validManifest.gameId})`,
        );
      }
    } catch (err) {
      console.error(`\n BUILD FAILED in module :`);
    }
  }
  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(catalog, null, 2));
  console.log(`V1 Build Complete. Saved to src/generated/catalog.json`);
  process.exit(0);
}

buildCatalog();
