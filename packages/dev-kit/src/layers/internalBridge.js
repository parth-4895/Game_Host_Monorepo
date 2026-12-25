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
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}

function extractBridgeRoute(pathname) {
  if (pathname.startsWith("/bridge/v1/")) return pathname.slice("/bridge/v1".length);
  if (pathname.startsWith("/__internal/")) return pathname.slice("/__internal".length);
  return null;
}

function isAuthorized(req, url, bridgeToken) {
  if (!bridgeToken) return true;
  if (req.headers.authorization === `Bearer ${bridgeToken}`) return true;
  return url.searchParams.get("bridgeToken") === bridgeToken;
}

/**
 * Control-plane HTTP + SSE bridge exposed on Game-Server (`/bridge/v1/*` and `/__internal/*`).
 * Allows any developer API server (Express, Fastify, Python, Go, curl) to manage rooms,
 * mint WS tickets/JWTs, inspect health, and consume game events without requiring Redis.
 */
export function createInternalBridgeHandler({
  getGameServer,
  commandStream = null,
  subscribeEvents = null,
  wsAuthSecret = null,
  bridgeToken = null,
}) {
  const sseClients = new Set();

  const handler = (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const route = extractBridgeRoute(url.pathname);
    if (!route) return false;

    if (!isAuthorized(req, url, bridgeToken)) {
      sendJson(res, 401, { code: "E_AUTH_INVALID" });
      return true;
    }

    (async () => {
      const gs = getGameServer();
      if (!gs) {
        sendJson(res, 503, { code: "E9107", message: "Game server unavailable" });
        return;
      }

      if (req.method === "GET" && route === "/health") {
        sendJson(res, 200, gs.health());
        return;
      }

      if (req.method === "GET" && route === "/events") {
        if (typeof subscribeEvents !== "function") {
          sendJson(res, 501, { code: "E9101", message: "Bridge event stream unavailable" });
          return;
        }
        const rawStreams = (url.searchParams.get("streams") ?? "*").trim() || "*";
        const streams = rawStreams === "*"
          ? ["*"]
          : rawStreams.split(",").map((s) => s.trim()).filter(Boolean);

        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-store",
          connection: "keep-alive",
        });
        res.write(": connected\n\n");

        let closed = false;
        const keepAlive = setInterval(() => {
          if (!closed) res.write(": ping\n\n");
        }, 15_000);
        keepAlive.unref?.();

        let unsub = () => {};
        const closeClient = () => {
          if (closed) return;
          closed = true;
          clearInterval(keepAlive);
          sseClients.delete(closeClient);
          Promise.resolve(unsub()).catch(() => {});
          if (!res.writableEnded) res.end();
        };
        sseClients.add(closeClient);
        req.on("close", closeClient);

        unsub = await subscribeEvents(streams, (streamName, payload, id) => {
          if (closed || res.writableEnded) return;
          if (id !== undefined && id !== null) res.write(`id: ${String(id)}\n`);
          res.write(`event: ${streamName}\ndata: ${JSON.stringify({ stream: streamName, id: id ?? null, payload })}\n\n`);
        });
        if (closed) {
          Promise.resolve(unsub()).catch(() => {});
        }
        return;
      }

      if (req.method === "POST" && route === "/commands") {
        if (!commandStream) {
          sendJson(res, 501, { code: "E9101", message: "Bridge commands unavailable" });
          return;
        }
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

      if (req.method === "GET" && route.startsWith("/commands/")) {
        if (!commandStream) {
          sendJson(res, 501, { code: "E9101", message: "Bridge commands unavailable" });
          return;
        }
        const requestId = decodeURIComponent(route.slice("/commands/".length));
        const userId = url.searchParams.get("userId") ?? "";
        const result = await commandStream.getResult(requestId, userId);
        if (!result) {
          sendJson(res, Errors.COMMAND_REQUEST_NOT_FOUND.status, { code: Errors.COMMAND_REQUEST_NOT_FOUND.code });
          return;
        }
        sendJson(res, 200, result);
        return;
      }

      const roomMatch = route.match(/^\/rooms\/([^/]+)(\/ticket)?$/);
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

  handler.closeStreams = () => {
    for (const closeClient of [...sseClients]) {
      closeClient();
    }
  };

  return handler;
}
