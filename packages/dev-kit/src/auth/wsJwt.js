import crypto from "node:crypto";
import { AppError, Errors } from "@game-portal/errors";

function toBase64Url(value) {
  return Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
}

function fromBase64Url(segment) {
  return Buffer.from(segment, "base64url");
}

/**
 * Sign a short-lived HS256 WebSocket join token for Option 3 stateless auth.
 * Compatible with any standard JWT library (HS256) in Node, Python, Go, etc.
 */
export function signWsJoinToken({ secret, userId, roomId, ttlSec = 20, extra = {}, nowSec = Math.floor(Date.now() / 1000) }) {
  if (!secret || typeof secret !== "string") {
    throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, { field: "wsAuthSecret" });
  }
  if (!userId || !roomId) {
    throw new AppError(Errors.WS_TOKEN_DATA_INVALID, { field: "userId/roomId" });
  }
  const iat = Math.floor(nowSec);
  const exp = iat + Math.max(1, Math.floor(ttlSec));
  const header = toBase64Url({ alg: "HS256", typ: "JWT" });
  const payload = toBase64Url({ ...extra, sub: userId, userId, roomId, iat, exp });
  const sig = crypto.createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

/**
 * Verify an HS256 WebSocket join token and extract { userId, roomId, payload }.
 */
export function verifyWsJoinToken(token, secret, { nowSec = Math.floor(Date.now() / 1000) } = {}) {
  if (!token || typeof token !== "string") {
    throw new AppError(Errors.WS_TOKEN_MISSING);
  }
  if (!secret || typeof secret !== "string") {
    throw new AppError(Errors.WS_TICKET_INVALID, { reason: "missing_secret" });
  }
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new AppError(Errors.WS_TICKET_INVALID, { reason: "malformed_jwt" });
  }
  const [headerB64, payloadB64, sigB64] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(fromBase64Url(headerB64).toString("utf8"));
    payload = JSON.parse(fromBase64Url(payloadB64).toString("utf8"));
  } catch {
    throw new AppError(Errors.WS_TICKET_INVALID, { reason: "malformed_jwt" });
  }
  if (header?.alg !== "HS256") {
    throw new AppError(Errors.WS_TICKET_INVALID, { reason: "unsupported_alg" });
  }
  const expected = crypto.createHmac("sha256", secret).update(`${headerB64}.${payloadB64}`).digest();
  let actual;
  try {
    actual = fromBase64Url(sigB64);
  } catch {
    throw new AppError(Errors.WS_TICKET_INVALID, { reason: "invalid_sig" });
  }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    throw new AppError(Errors.WS_TICKET_INVALID, { reason: "invalid_sig" });
  }
  if (typeof payload?.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= nowSec) {
    throw new AppError(Errors.WS_TICKET_INVALID, { reason: "expired" });
  }
  const userId = payload.sub ?? payload.userId;
  const roomId = payload.roomId;
  if (typeof userId !== "string" || !userId || typeof roomId !== "string" || !roomId) {
    throw new AppError(Errors.WS_TOKEN_DATA_INVALID, { kind: "jwt" });
  }
  return { userId, roomId, payload };
}
