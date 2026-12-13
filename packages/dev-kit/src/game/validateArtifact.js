import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { validateSubmissionManifest } from "game-plugin-sdk/ManifestSchema.js";

const CLIENT_TYPES = new Set([".html", ".js", ".css", ".json", ".png", ".jpg", ".jpeg", ".webp", ".svg", ".woff2", ".mp3", ".ogg", ".wasm", ".ico"]);
export const ARTIFACT_LIMITS = Object.freeze({ files: 2000, fileBytes: 20 * 1024 * 1024, totalBytes: 50 * 1024 * 1024 });

export async function validateArtifact({ directory, registration, tag, limits = ARTIFACT_LIMITS }) {
  const root = await fs.realpath(directory);
  const files = [];
  let bytes = 0;
  let entries = 0;
  async function walk(relative = "") {
    if (relative.split("/").length > 20) throw new Error("Artifact directory nesting is too deep");
    for (const name of await fs.readdir(path.join(root, relative))) {
      if (++entries > limits.files * 2) throw new Error("Artifact contains too many directory entries");
      const rel = relative ? `${relative}/${name}` : name;
      if (!/^[a-zA-Z0-9_.\-/]+$/.test(rel) || name === "." || name === "..") throw new Error(`Unsafe artifact path: ${rel}`);
      const stat = await fs.lstat(path.join(root, rel));
      if (stat.isSymbolicLink()) throw new Error(`Artifact links are forbidden: ${rel}`);
      if (stat.isDirectory()) { await walk(rel); continue; }
      if (!stat.isFile() || stat.size > limits.fileBytes) throw new Error(`Invalid or oversized artifact file: ${rel}`);
      if (rel !== "manifest.json" && !["server/index.js", "server/context.js"].includes(rel) &&
          !(rel.startsWith("client/") && CLIENT_TYPES.has(path.extname(rel).toLowerCase()))) throw new Error(`Unexpected artifact file: ${rel}`);
      bytes += stat.size;
      files.push({ path: rel, size: stat.size });
      if (files.length > limits.files || bytes > limits.totalBytes) throw new Error("Artifact exceeds size or file-count budget");
    }
  }
  await walk();
  const manifestFile = files.find(f => f.path === "manifest.json");
  if (!manifestFile || manifestFile.size > 16384) throw new Error("Missing or oversized manifest.json");
  const manifest = validateSubmissionManifest(JSON.parse(await fs.readFile(path.join(root, "manifest.json"), "utf8")), registration);
  if (tag !== undefined && tag !== `v${manifest.version}`) throw new Error("Git tag must equal v + manifest.version");
  const names = new Set(files.map(f => f.path));
  if (!names.has("client/index.html")) throw new Error("Missing client/index.html");
  for (const file of ["server/index.js", "server/context.js"]) {
    if ((manifest.executionModel !== "singleplayer") !== names.has(file)) throw new Error(`Unexpected or missing ${file} for ${manifest.executionModel}`);
  }
  files.sort((a, b) => a.path.localeCompare(b.path, "en"));
  for (const file of files) file.sha256 = createHash("sha256").update(await fs.readFile(path.join(root, file.path))).digest("hex");
  return { manifest, files, bytes };
}
