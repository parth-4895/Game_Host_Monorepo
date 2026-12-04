import fs from "node:fs/promises";
import path from "node:path";
import { crc32 } from "node:zlib";
import { createHash } from "node:crypto";

// Deterministic ZIP32, stored entries. No platform zip commands or shell interpolation.
// Input is the bounded file list produced by validateArtifact.
export async function archiveArtifact(directory, files, output) {
  const entries = [], central = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.path);
    const data = await fs.readFile(path.join(directory, file.path));
    const hash = createHash("sha256").update(data).digest("hex");
    if (hash !== file.sha256) throw new Error(`Artifact changed after validation: ${file.path}`);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6); header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc32(data), 14); header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22); header.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6);
    header.copy(c, 8, 6, 28); c.writeUInt32LE(offset, 42);
    central.push(c, name); entries.push(header, name, data);
    offset += header.length + name.length + data.length;
  }
  const directoryBytes = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directoryBytes.length, 12); end.writeUInt32LE(offset, 16);
  const zip = Buffer.concat([...entries, directoryBytes, end]);
  const sha256 = createHash("sha256").update(zip).digest("hex");
  await fs.writeFile(output, zip, { flag: "wx" });
  await fs.writeFile(`${output}.sha256`, `${sha256}  ${path.basename(output)}\n`, { flag: "wx" });
  return { output, sha256 };
}
