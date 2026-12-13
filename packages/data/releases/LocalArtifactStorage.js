import fs from "node:fs/promises";
import path from "node:path";
import { safeKey, verifyBytes, MAX_OBJECT_BYTES } from "./artifactKeys.js";

export class LocalArtifactStorage {
  constructor({ root, publicBaseUrl }) {
    const url=new URL(publicBaseUrl);
    if(!['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)throw new Error('Public asset URL must not contain credentials or query strings');
    this.root = path.resolve(root); this.publicBaseUrl = publicBaseUrl.replace(/\/$/, "");
  }
  publicUrl(key) { return `${this.publicBaseUrl}/${safeKey(key).split("/").map(encodeURIComponent).join("/")}`; }
  async #file(visibility, key, create = false) {
    if (!["public", "private"].includes(visibility)) throw new Error("Unknown artifact visibility");
    const base = path.join(this.root, visibility);
    if (create) await fs.mkdir(base, { recursive: true });
    if((await fs.lstat(this.root)).isSymbolicLink())throw new Error('Artifact root must not be a symlink');
    // Reject existing symlink components before following them. Keys cannot escape the root.
    let current = this.root;
    for (const part of [visibility, ...safeKey(key).split("/")]) {
      current = path.join(current, part);
      try { if ((await fs.lstat(current)).isSymbolicLink()) throw new Error("Artifact links are forbidden"); }
      catch (err) { if (err.code !== "ENOENT") throw err; }
    }
    return current;
  }
  async put({ visibility, key, body, sha256 }) {
    verifyBytes(body, sha256);
    const file = await this.#file(visibility, key, true);
    await fs.mkdir(path.dirname(file), { recursive: true });
    try { await fs.writeFile(file, body, { flag: "wx" }); }
    catch (err) { if (err.code !== "EEXIST") throw err; verifyBytes(await this.get({ visibility, key }), sha256); }
  }
  async get({ visibility, key }) {
    const file = await this.#file(visibility, key), stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > MAX_OBJECT_BYTES) throw new Error("Invalid artifact object");
    return fs.readFile(file);
  }
  async delete({ visibility, key }) {
    const file = await this.#file(visibility, key);
    await fs.unlink(file).catch(err => { if (err.code !== "ENOENT") throw err; });
  }
}
