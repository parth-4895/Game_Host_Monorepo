import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash, timingSafeEqual } from "node:crypto";
import { crc32, inflateRawSync } from "node:zlib";
import { ARTIFACT_LIMITS, validateArtifact } from "./validateArtifact.js";

export function validateGithubSubmission(submission, registration, actorId) {
  const fields = ["gameId", "publicName", "version", "releaseUrl", "sha256"];
  if (!submission || fields.some(k => typeof submission[k] !== "string") || Object.keys(submission).some(k => !fields.includes(k)))
    throw new Error("Invalid GitHub submission metadata");
  if (submission.gameId !== registration.gameId || submission.publicName !== registration.publicName)
    throw new Error("Submission does not match the registered game identity");
  if (!Array.isArray(registration.allowedSubmitterIds) || !/^\d+$/.test(String(actorId ?? "")) || !registration.allowedSubmitterIds.includes(String(actorId)))
    throw new Error("GitHub actor is not authorized for this registration");
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(registration.repository)) throw new Error("Invalid registered repository");
  if (!/^[a-f0-9]{64}$/.test(submission.sha256)) throw new Error("Expected a lowercase SHA-256 digest");
  const url = new URL(submission.releaseUrl);
  const expected = `/${registration.repository}/releases/download/v${encodeURIComponent(submission.version)}/game-bundle.zip`;
  if (url.protocol !== "https:" || url.host !== "github.com" || url.username || url.password || url.search || url.hash || url.pathname !== expected)
    throw new Error("Release URL must point to the registered repository and manifest version");
  return submission;
}

// Parse before writing anything. ZIP32 only; reject links, duplicates, alternate path
// spellings, encryption, oversized output and overlapping local entries.
export function readArtifactZip(zip, limits = ARTIFACT_LIMITS) {
  if (zip.length < 22 || zip.length > limits.totalBytes + 1024 * 1024) throw new Error("Archive size is outside the budget");
  const end = zip.length - 22;
  if (zip.readUInt32LE(end) !== 0x06054b50 || zip.readUInt16LE(end + 20) !== 0 || zip.readUInt16LE(end + 4) || zip.readUInt16LE(end + 6))
    throw new Error("Only single-disk ZIP32 archives without comments are supported");
  const count = zip.readUInt16LE(end + 10), size = zip.readUInt32LE(end + 12), offset = zip.readUInt32LE(end + 16);
  if (!count || count > limits.files || zip.readUInt16LE(end + 8) !== count || offset + size !== end) throw new Error("Invalid archive directory");
  const files = [], seen = new Set(), ranges = [];
  let cursor = offset, bytes = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || zip.readUInt32LE(cursor) !== 0x02014b50) throw new Error("Invalid ZIP entry");
    const flags = zip.readUInt16LE(cursor + 8), method = zip.readUInt16LE(cursor + 10);
    const crc = zip.readUInt32LE(cursor + 16), compressed = zip.readUInt32LE(cursor + 20), uncompressed = zip.readUInt32LE(cursor + 24);
    const nameLength = zip.readUInt16LE(cursor + 28), extra = zip.readUInt16LE(cursor + 30), comment = zip.readUInt16LE(cursor + 32);
    const local = zip.readUInt32LE(cursor + 42), mode = zip.readUInt32LE(cursor + 38) >>> 16;
    if (cursor + 46 + nameLength + extra + comment > end) throw new Error("Truncated ZIP directory");
    const name = zip.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    const parts = name.split("/");
    if (!/^[a-zA-Z0-9_.\-/]+$/.test(name) || parts.some(p => !p || p === "." || p === "..") ||
        seen.has(name.toLowerCase()) || ((mode & 0xf000) !== 0 && (mode & 0xf000) !== 0x8000)) throw new Error("Unsafe, duplicate or non-file ZIP path");
    seen.add(name.toLowerCase());
    bytes += uncompressed;
    if (flags & ~0x808 || ![0, 8].includes(method) || uncompressed > limits.fileBytes || bytes > limits.totalBytes || compressed > zip.length)
      throw new Error("Unsupported or oversized ZIP entry");
    if (local + 30 > offset || zip.readUInt32LE(local) !== 0x04034b50 || zip.readUInt16LE(local + 6) !== flags || zip.readUInt16LE(local + 8) !== method)
      throw new Error("Invalid local ZIP header");
    const ln = zip.readUInt16LE(local + 26), le = zip.readUInt16LE(local + 28), start = local + 30 + ln + le, finish = start + compressed;
    if (finish > offset || zip.subarray(local + 30, local + 30 + ln).toString("utf8") !== name || ranges.some(([a, b]) => local < b && finish > a))
      throw new Error("Overlapping or inconsistent ZIP entry");
    ranges.push([local, finish]);
    const packed = zip.subarray(start, finish);
    const data = method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: limits.fileBytes });
    if (data.length !== uncompressed || crc32(data) !== crc) throw new Error("ZIP checksum or size mismatch");
    files.push({ path: name, data });
    cursor += 46 + nameLength + extra + comment;
  }
  if (cursor !== end) throw new Error("Unexpected ZIP directory data");
  return files;
}

// This is a static gate: it never imports or executes submitted server/client code.
export async function verifyGithubSubmission({ submission, registration, actorId, archive }) {
  validateGithubSubmission(submission, registration, actorId);
  const stat = await fs.stat(archive);
  if (stat.size > ARTIFACT_LIMITS.totalBytes + 1024 * 1024) throw new Error("Archive too large");
  const zip = await fs.readFile(archive);
  const actual = createHash("sha256").update(zip).digest();
  if (!timingSafeEqual(actual, Buffer.from(submission.sha256, "hex"))) throw new Error("Archive differs from the submitted SHA-256");
  const files = readArtifactZip(zip);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "game-submission-"));
  try {
    for (const file of files) {
      const target = path.join(temp, file.path);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, file.data, { flag: "wx" });
    }
    const report = await validateArtifact({ directory: temp, registration });
    if (report.manifest.version !== submission.version) throw new Error("Submission version does not match artifact manifest");
    return { ...report, sha256: submission.sha256 };
  } finally { await fs.rm(temp, { recursive: true, force: true }); }
}
