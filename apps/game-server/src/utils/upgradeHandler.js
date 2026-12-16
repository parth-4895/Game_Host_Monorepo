import crypto from "node:crypto";
import { AppError, Errors, toAppError } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";

const log = getLogger("upgrade");
const WS_PATH = "/ws";

function fromBase64Url(segment) {
  return Buffer.from(segment, "base64url");
}

// Verify an HS256 JWT signed by an external API server using WS_AUTH_SECRET.
function verifyHs256Jwt(token, secret, nowSec = Math.floor(Date.now() / 1000)) {
  const parts = String(token).split(".");
  if (parts.length !== 3) return null;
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
  return { userId, roomId };
}

export class UpgradeHandler {
  constructor(wss, redisWsTokenVerifer, reconnectTokenRepo, { wsAuthSecret = null } = {}) {
    this.wss = wss;
    this.redisWsTokenVerifer = redisWsTokenVerifer;
    this.reconnectTokenRepo = reconnectTokenRepo;
    this.wsAuthSecret = wsAuthSecret || null;
  }

  // Three ways in:
  //   ?token=<jwt>      stateless HS256 join token signed with WS_AUTH_SECRET
  //   ?token=<ticket>   one-time ws ticket issued by the api server (GETDEL)
  //   ?resume=<token>   single-use reassumption token from HANDSHAKE_COMPLETE
  // attaches the userId and roomId to the socket and hands it to the connection event
  async handleUpgrade(request, socket, head) {
    let userData;
    let via;
    try {
      const url = new URL(request.url, `http://${request.headers.host}`);
      if (url.pathname !== WS_PATH) {
        throw new AppError(Errors.WS_INVALID_PATH, { path: url.pathname });
      }
      const ticket = url.searchParams.get("token");
      const resume = url.searchParams.get("resume");

      if (ticket) {
        const looksLikeJwt = ticket.split(".").length === 3;
        if (this.wsAuthSecret && (looksLikeJwt || !this.redisWsTokenVerifer)) {
          via = "jwt";
          userData = verifyHs256Jwt(ticket, this.wsAuthSecret);
        } else if (this.redisWsTokenVerifer) {
          via = "ticket";
          userData = await this.redisWsTokenVerifer.consumeToken(ticket);
        } else {
          throw new AppError(Errors.WS_TICKET_INVALID, { reason: "no_verifier" });
        }
      } else if (resume && this.reconnectTokenRepo) {
        via = "resume";
        userData = await this.reconnectTokenRepo.consumeToken(resume);
      } else {
        throw new AppError(Errors.WS_TOKEN_MISSING);
      }
      if (!userData?.userId || !userData?.roomId) {
        throw new AppError(Errors.WS_TOKEN_DATA_INVALID, { via });
      }
    } catch (err) {
      // the http 401 carries only the code
      const error = toAppError(err);
      log.fail(error, "upgrade refused", { ip: request.socket?.remoteAddress }, "info");
      socket.write(`HTTP/1.1 401 Unauthorized\r\nX-Error-Code: ${error.code}\r\n\r\n`);
      socket.destroy();
      return;
    }

    log.debug({ userId: userData.userId, roomId: userData.roomId, via }, "upgrade accepted");
    this.wss.handleUpgrade(request, socket, head, (ws) => {
      ws.userId = userData.userId;
      ws.roomId = userData.roomId;
      this.wss.emit("connection", ws, request);
    });
  }
}
