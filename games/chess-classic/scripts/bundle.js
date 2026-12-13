import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildGame } from "../../../packages/dev-kit/src/game/buildGame.js";

const gameDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { default: manifest } = await import("../manifest.json", { with: { type: "json" } });
const outDir = path.resolve(gameDir, "../../.games-dist/chess-classic", manifest.version);
const result = await buildGame({ gameDir, outDir, thirdParty: false });
console.log(`[bundle] Created ${result.manifest.publicName}@${result.manifest.version} -> ${result.outDir}`);
