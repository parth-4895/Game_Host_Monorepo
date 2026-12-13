import fs from "node:fs/promises";
import path from "node:path";
import { buildServer } from './buildServer.js';
import { build as viteBuild } from "vite";
import { manifestSchema, validateSubmissionManifest } from "game-plugin-sdk/ManifestSchema.js";

// Runs only on the author's machine/CI. Ingestion accepts the resulting artifact and
// never evaluates vite.config.js, installs dependencies or executes lifecycle scripts.
export async function buildGame({ gameDir, outDir, thirdParty = true }) {
  const source = await fs.realpath(gameDir);
  const output = path.resolve(outDir);
  if (source === output || source.startsWith(output + path.sep)) throw new Error("Output cannot contain the source game");
  const raw = JSON.parse(await fs.readFile(path.join(source, "manifest.json"), "utf8"));
  const manifest = thirdParty ? validateSubmissionManifest(raw) : manifestSchema.parse(raw);
  // Never remove an existing directory supplied by the caller.
  await fs.mkdir(path.dirname(output), { recursive: true });
  try { await fs.lstat(output); throw new Error("Output already exists; choose a new output directory"); }
  catch (err) { if (err.code !== "ENOENT") throw err; }
  const stage = await fs.mkdtemp(path.join(path.dirname(output), ".game-build-"));
  try {
    await fs.writeFile(path.join(stage, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    if (manifest.executionModel !== "singleplayer") {
      await buildServer({gameDir:source,outDir:path.join(stage,'server')});
    }
    // Explicit roots make this independent of the invoking process's working directory.
    await viteBuild({
      root: path.join(source, "client"), configFile: path.join(source, "vite.config.js"),
      base: "./", mode: "production", clearScreen: false,
      build: { outDir: path.join(stage, "client"), emptyOutDir: true },
    });
    await fs.rename(stage, output);
    return { manifest, outDir: output };
  } catch (err) {
    // stage is the exact directory returned by mkdtemp, never a caller-computed target.
    await fs.rm(stage, { recursive: true, force: true });
    throw err;
  }
}
