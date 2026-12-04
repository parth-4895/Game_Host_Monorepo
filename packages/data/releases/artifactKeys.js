import { createHash } from "node:crypto";
export const sha256 = data => createHash("sha256").update(data).digest("hex");
export const MAX_OBJECT_BYTES = 64 * 1024 * 1024;
export function safeKey(key) {
  if (typeof key !== "string" || key.length > 1024 || !/^[A-Za-z0-9_.+\-/]+$/.test(key) ||
    key.split("/").some(s => !s || s === "." || s === ".." || /[. ]$/.test(s))) throw new Error("Unsafe artifact key");
  return key;
}
export function verifyBytes(bytes, expected) {
  if (!/^[a-f0-9]{64}$/.test(expected) || bytes.length > MAX_OBJECT_BYTES || sha256(bytes) !== expected) throw new Error("Artifact SHA-256 mismatch or size budget exceeded");
  return bytes;
}
export function mimeType(key) {
  return ({html:"text/html; charset=utf-8",js:"text/javascript; charset=utf-8",css:"text/css",json:"application/json",png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",webp:"image/webp",svg:"image/svg+xml",woff2:"font/woff2",mp3:"audio/mpeg",ogg:"audio/ogg",wasm:"application/wasm",zip:"application/zip"})[key.split(".").at(-1)] ?? "application/octet-stream";
}
