import fs from "node:fs/promises";
import path from "node:path";
import { verifyBytes } from "@game-portal/data/releases/artifactKeys.js";

export class VerifiedPluginCache {
  constructor({storage,directory}) {this.storage=storage;this.directory=path.resolve(directory);}
  async read(plugin) {
    if(!/^[a-f0-9]{64}$/.test(plugin.sha256))throw new Error("Invalid plugin hash");
    const file=path.join(this.directory,`${plugin.sha256}.js`);
    try {
      const stat=await fs.lstat(file);if(stat.isSymbolicLink()||!stat.isFile()||stat.size>20*1024*1024)throw new Error("Invalid plugin cache file");
      return verifyBytes(await fs.readFile(file),plugin.sha256).toString('utf8');
    } catch(e) {if(e.code!=='ENOENT')throw e;}
    const bytes=verifyBytes(await this.storage.get({visibility:'private',key:plugin.key}),plugin.sha256);
    await fs.mkdir(this.directory,{recursive:true,mode:0o700});
    try{await fs.writeFile(file,bytes,{flag:'wx',mode:0o600});}
    catch(e){if(e.code!=='EEXIST')throw e;verifyBytes(await fs.readFile(file),plugin.sha256);}
    return bytes.toString('utf8');
  }
}
