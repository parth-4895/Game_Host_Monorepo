import crypto from "node:crypto";
import { AppError, Errors, isAppError, statusOf } from "@game-portal/errors";
import { validateRoomJoin } from "@game-portal/data/rooms/validateRoomJoin.js";
import { signWsJoinToken } from "../auth/wsJwt.js";

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    req.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > 256 * 1024) {
        reject(new AppError(Errors.COMMAND_BAD_REQUEST, { reason: "bridge body too large" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new AppError(Errors.COMMAND_BAD_REQUEST, { reason: "invalid json" }));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
}

/**
 * Create a lightweight internal HTTP request handler for single-machine `split` + `memory` mode
 * so a separate API process can talk to the game-server process without Redis.
 */
export function createInternalBridgeHandler({
  getGameServer,
  commandStream,
  wsAuthSecret = null,
  bridgeToken = null,
}) {
  return (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (!url.pathname.startsWith("/__internal/")) return false;

    if (bridgeToken && req.headers.authorization !== `Bearer ${bridgeToken}`) {
      sendJson(res, 401, { code: "E_AUTH_INVALID" });
      return true;
    }

    (async () => {
      const gs = getGameServer();
      if (!gs) {
        sendJson(res, 503, { code: "E9107", message: "Game server unavailable" });
        return;
      }

      if (req.method === "POST" && url.pathname === "/__internal/commands") {
        const body = await readJsonBody(req);
        const result = await commandStream.send(body);
        if (!result.ok) {
          const code = result.error?.code ?? "E9001";
          sendJson(res, statusOf(code), { code, ...(result.error?.reason ? { reason: result.error.reason } : {}) });
          return;
        }
        sendJson(res, 200, result.data);
        return;
      }

      if (req.method === "GET" && url.pathname.startsWith("/__internal/commands/")) {
        const requestId = decodeURIComponent(url.pathname.slice("/__internal/commands/".length));
        const userId = url.searchParams.get("userId") ?? "";
        const result = await commandStream.getResult(requestId, userId);
        if (!result) {
          sendJson(res, Errors.COMMAND_REQUEST_NOT_FOUND.status, { code: Errors.COMMAND_REQUEST_NOT_FOUND.code });
          return;
        }
        sendJson(res, 200, result);
        return;
      }

      const roomMatch = url.pathname.match(/^\/__internal\/rooms\/([^/]+)(\/ticket)?$/);
      if (roomMatch) {
        const roomId = decodeURIComponent(roomMatch[1]);
        const isTicket = Boolean(roomMatch[2]);
        const room = await gs.roomStore.getRoom(roomId);
        if (!isTicket && req.method === "GET") {
          sendJson(res, 200, room);
          return;
        }
        if (isTicket && req.method === "POST") {
          const { userId, ttlSec = 20 } = await readJsonBody(req);
          validateRoomJoin(room, userId);
          const wsUrl = room.wsUrl ?? gs.wsUrl;
          if (wsAuthSecret) {
            const token = signWsJoinToken({ secret: wsAuthSecret, userId, roomId: room.roomId, ttlSec });
            sendJson(res, 200, { roomId: room.roomId, wsUrl, token, wsAuthUrl: `${wsUrl}/ws?token=${token}` });
            return;
          }
          const token = crypto.randomBytes(32).toString("hex");
          await gs.wsTickets.saveToken(userId, room.roomId, token, ttlSec);
          sendJson(res, 200, { roomId: room.roomId, wsUrl, token, wsAuthUrl: `${wsUrl}/ws?token=${token}` });
          return;
        }
      }

      sendJson(res, 404, { code: "E9101" });
    })().catch((err) => {
      if (isAppError(err)) {
        sendJson(res, err.status, err.toClient());
        return;
      }
      sendJson(res, 500, { code: "E9001", message: err?.message });
    });

    return true;
  };
}
