// packages/dev-kit/src/devApi/createDevApiApp.js
//
// Fake local platform API for the developer kit.
//
// Implements only the routes the shell actually calls (from platformApi.js and
// GameSession.js), plus /__dev/* for the dev-pane UI.  Everything else returns
// 501 E9101 so the shell fails fast instead of hanging.
//
// Design decisions (per WP4 review):
//   - No JOIN_ROOM command added to STREAM_COMMANDS.  The ticket route mirrors
//     the production path: read room from memory store, call validateRoomJoin,
//     issue a ws ticket.  Same logic, different store.
//   - /host/session/login (real email/password) is intentionally absent; the
//     catch-all returns 501 E9101 for it.
//   - CORS is restricted to the exact ports the dev kit allocates (B … B+N-1).
//     The SSE endpoint gets the same CORS headers.
//   - The injectable `now` function lets tests fast-forward the clock.

import crypto from "node:crypto";
import express from "express";
import { AppError, Errors, isAppError, statusOf } from "@game-portal/errors";
import { validateRoomJoin } from "@game-portal/data/rooms/validateRoomJoin.js";
import { signWsJoinToken } from "../auth/wsJwt.js";
import { FAKE_USERS, findFakeUser } from "./fakeUsers.js";
import { createSingleplayerRouter } from "../../../../apps/api/src/routes/singleplayer.js";
import { createAsyncGamesRouter } from "../../../../apps/api/src/routes/async-games.js";

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function errorResponse(res, error) {
  if (isAppError(error)) {
    return res.status(error.status).json(error.toClient());
  }
  const internal = new AppError(Errors.INTERNAL_ERROR, { original: error?.message }, error);
  return res.status(500).json(internal.toClient());
}

function unsupported(res) {
  return res.status(Errors.DEVKIT_UNSUPPORTED.status).json({ code: Errors.DEVKIT_UNSUPPORTED.code });
}

/** Issue a ws join URL via JWT (when wsAuthSecret is set) or memory ticket store. */
async function issueWsJoinUrl({ wsTicketStore, wsAuthSecret, userId, roomId, wsUrl }) {
  if (wsAuthSecret) {
    const token = signWsJoinToken({ secret: wsAuthSecret, userId, roomId });
    return `${wsUrl}/ws?token=${token}`;
  }
  const token = crypto.randomBytes(32).toString("hex");
  await wsTicketStore.saveToken(userId, roomId, token);
  return `${wsUrl}/ws?token=${token}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Session store  (Map<sessionToken, user>)
// ─────────────────────────────────────────────────────────────────────────────

function createSessionStore() {
  const sessions = new Map();
  return {
    create(user) {
      const token = crypto.randomBytes(24).toString("hex");
      sessions.set(token, user);
      return token;
    },
    get(token) {
      return sessions.get(token) ?? null;
    },
    delete(token) {
      sessions.delete(token);
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// CORS helper
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Build the set of allowed origins from the dev-kit port range.
 * basePort … basePort+count-1  (e.g. 5000-5007 for 8 panes)
 */
function buildAllowedOrigins(basePort, count) {
  const origins = new Set();
  for (let i = 0; i < count; i++) {
    origins.add(`http://127.0.0.1:${basePort + i}`);
    origins.add(`http://localhost:${basePort + i}`);
  }
  return origins;
}

function corsHeaders(allowedOrigins, allowOrigin, req, res) {
  const origin = req.headers.origin;
  const ok = origin && (allowedOrigins.has(origin) || (typeof allowOrigin === "function" && allowOrigin(origin)));
  if (ok) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "content-type,x-session,x-user,idempotency-key");
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Auth middleware
// ─────────────────────────────────────────────────────────────────────────────

function authMiddleware(sessionStore) {
  return (req, res, next) => {
    const sessionToken = req.headers["x-session"];
    if (!sessionToken) {
      // Matches production auth error (401 with no AppError code)
      return res.status(401).json({ code: "E_AUTH_MISSING", message: "x-session header required" });
    }
    const user = sessionStore.get(sessionToken);
    if (!user) {
      // Mirror production: unknown session → 401
      return res.status(401).json({ code: "E_AUTH_INVALID", message: "unknown or expired session" });
    }
    req.user = { ...user, userId: user.id };
    next();
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Factory
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {object} opts
 * @param {object} opts.gameServer   – return value of createGameServer() (provides commands, wsTickets, roomStore)
 * @param {number} [opts.basePort=5000]  – first port of the pane range
 * @param {number} [opts.paneCount=8]    – number of pane ports (allowed CORS origins)
 * @param {object} [opts.extraConfig={}] – merged into /__dev/config.json
 */
export function createDevApiApp({
  gameServer = null,
  gameServerClient = null,
  wsAuthSecret = null,
  localServices = null,
  basePort = 5000,
  paneCount = 8,
  extraOrigins = [],
  allowOrigin = null,
  extraConfig = {},
  requestMiddleware = null,
} = {}) {
  const sessionStore = createSessionStore();
  const allowedOrigins = buildAllowedOrigins(basePort, paneCount);
  for (const origin of extraOrigins) allowedOrigins.add(origin);

  const app = express();
  app.use(express.json());
  app.disable("x-powered-by");

  // CORS for all routes
  app.use((req, res, next) => {
    corsHeaders(allowedOrigins, allowOrigin, req, res);
    if (req.method === "OPTIONS") return res.status(204).end();
    next();
  });

  if (typeof requestMiddleware === "function") {
    app.use(requestMiddleware);
  }

  // ── /host/* ──────────────────────────────────────────────────────────────

  // POST /host/session/dev-login  { name } → { user, session }
  // Maps name → fixed Slot 1-8.
  app.post("/host/session/dev-login", (req, res) => {
    const { name } = req.body ?? {};
    const user = findFakeUser(name);
    if (!user) {
      return res.status(400).json({
        error: `Unknown dev user "${name}". Valid names: ${FAKE_USERS.map((u) => u.name).join(", ")}`,
      });
    }
    const sessionToken = sessionStore.create(user);
    // Shape mirrors production /host/session/login response so platformApi.js
    // stores it as { user, session } and can read session.user.id later.
    return res.status(200).json({ user: { id: user.id, email: user.email, name: user.name }, session: sessionToken });
  });

  // GET /host/config → { devLogin: true }
  app.get("/host/config", (_req, res) => {
    return res.status(200).json({ devLogin: true });
  });

  // GET /host/ice → empty ICE servers (WebSocket-only local dev)
  app.get("/host/ice", (req, res) => {
    // Requires a valid session (x-session) so the shell can tell it's authed.
    const sessionToken = req.headers["x-session"];
    if (sessionToken && !sessionStore.get(sessionToken)) {
      return res.status(401).json({ code: "E_AUTH_INVALID", message: "unknown or expired session" });
    }
    return res.status(200).json({ iceServers: [] });
  });

  // All other /host/* → 501
  app.use("/host", (_req, res) => unsupported(res));

  // ── /api/* (protected by x-session) ──────────────────────────────────────

  const auth = authMiddleware(sessionStore);
  const hasRoomBackend = Boolean(gameServer || gameServerClient);
  if (!hasRoomBackend) app.use("/api/rooms", auth, (_req, res) => unsupported(res));

  if (localServices) {
    app.use("/api/singleplayer", createSingleplayerRouter({ sessionManager: localServices.sessionManager, authMiddleware: auth }));
    app.use("/api/async-games", createAsyncGamesRouter({ asyncGameService: localServices.asyncGameService, redis: localServices.redis, authMiddleware: auth }));
  }

  // GET /api/users/getUser → minimal profile stub
  app.get("/api/users/getUser", auth, (req, res) => {
    const u = req.user;
    return res.status(200).json({
      id: u.id,
      email: u.email,
      name: u.name,
      userId:u.id,displayName:u.name,isGuest:true,level:0,equippedCosmetics:{},gameData:{},
      avatarUrl: null,
      createdAt: new Date(0).toISOString(),
    });
  });

  // GET /api/users/getEnergy → stub energy (shell reads this on startup)
  app.get("/api/users/getEnergy", auth, (_req, res) => {
    return res.status(200).json({ current: 100, max: 100, nextRechargeAt: null, rechargeRatePerMinute: 1 });
  });

  // GET /api/users/:userId → public profile for another fake dev user (used by GameSession.#loadProfiles)
  app.get("/api/users/:userId", auth, (req, res) => {
    const user = FAKE_USERS.find((u) => u.id === req.params.userId);
    if (!user) {
      return res.status(404).json({ code: "USER_NOT_FOUND", message: "Unknown dev user" });
    }
    return res.status(200).json({
      id: user.id,
      userId: user.id,
      name: user.name,
      username: user.name,
      displayName: user.name,
      isGuest: true,
      level: 0,
      avatarUrl: null,
      equippedCosmetics: {},
      gameData: {},
      createdAt: new Date(0).toISOString(),
    });
  });

  // POST /api/rooms  { gameId, settings? }
  //   → { requestId, roomId, gameId, gameVersion, maxPlayer, minPlayer, machineId, wsUrl, wsAuthUrl }
  app.post("/api/rooms", auth, async (req, res) => {
    try {
      const { userId } = req.user;
      const { gameId, settings } = req.body ?? {};
      if (typeof gameId !== "string" || !gameId) {
        throw new AppError(Errors.COMMAND_BAD_REQUEST, { field: "gameId" });
      }

      if (gameServerClient) {
        const room = await gameServerClient.createRoom({
          gameId,
          userId,
          settings,
          requestId: req.get("Idempotency-Key"),
        });
        return res.status(201).json(room);
      }

      const result = await gameServer.commands.execute({
        command: "CREATE_ROOM",
        userId,
        payload: { gameId, settings },
      });

      if (result.ok) {
        const { roomId, wsUrl } = result.data;
        const wsAuthUrl = await issueWsJoinUrl({
          wsTicketStore: gameServer.wsTickets,
          wsAuthSecret,
          userId,
          roomId,
          wsUrl,
        });
        // Golden shape (confirmed from RoomCommandHandler.#createRoom):
        // { roomId, gameId, gameVersion, maxPlayer, minPlayer, machineId, wsUrl, wsAuthUrl }
        return res.status(201).json({ ...result.data, wsAuthUrl });
      }

      // Command failed
      const errCode = result.error?.code ?? "E9001";
      return res.status(statusOf(errCode)).json({ code: errCode });
    } catch (error) {
      return errorResponse(res, error);
    }
  });

  // POST /api/rooms/:roomId/ticket
  //   → { roomId, wsAuthUrl }
  //   Valid for: new players (waiting + capacity), returning players (any non-left status), rejoin (refresh).
  app.post("/api/rooms/:roomId/ticket", auth, async (req, res) => {
    try {
      const { userId } = req.user;
      if (gameServerClient) {
        const join = await gameServerClient.mintJoinUrl({ roomId: req.params.roomId, userId });
        return res.status(200).json({ roomId: join.roomId, wsAuthUrl: join.wsAuthUrl });
      }
      // Throws ROOM_NOT_FOUND if room doesn't exist (mirrors production)
      const room = await gameServer.roomStore.getRoom(req.params.roomId);
      // Shared validation — throws E2004 / E2002 / E2003 as appropriate
      validateRoomJoin(room, userId);
      const wsAuthUrl = await issueWsJoinUrl({
        wsTicketStore: gameServer.wsTickets,
        wsAuthSecret,
        userId,
        roomId: room.roomId,
        wsUrl: room.wsUrl,
      });
      // Golden shape (confirmed from production rooms.js L100):
      // { roomId, wsAuthUrl }
      return res.status(200).json({ roomId: room.roomId, wsAuthUrl });
    } catch (error) {
      return errorResponse(res, error);
    }
  });

  // POST /api/rooms/:roomId/leave
  //   → { requestId, roomId, left: true }  (confirmed from RoomCommandHandler.#leaveRoom)
  app.post("/api/rooms/:roomId/leave", auth, async (req, res) => {
    try {
      if (gameServerClient) {
        const data = await gameServerClient.leaveRoom({ roomId: req.params.roomId, userId: req.user.userId });
        return res.status(200).json(data);
      }
      const result = await gameServer.commands.execute({
        command: "LEAVE_ROOM",
        userId: req.user.userId,
        roomId: req.params.roomId,
      });
      if (result.ok) {
        // Golden shape (confirmed from RoomCommandHandler.#leaveRoom):
        // { roomId, left: true }
        return res.status(200).json({ ...result.data });
      }
      const errCode = result.error?.code ?? "E9001";
      return res.status(statusOf(errCode)).json({ code: errCode });
    } catch (error) {
      return errorResponse(res, error);
    }
  });

  // POST /api/rooms/:roomId/kick  { targetUserId, reason? }
  //   → { requestId, roomId, kickedUserId }  (confirmed from RoomCommandHandler.#kickPlayer)
  app.post("/api/rooms/:roomId/kick", auth, async (req, res) => {
    try {
      const { targetUserId, reason } = req.body ?? {};
      if (gameServerClient) {
        const data = await gameServerClient.kickPlayer({
          roomId: req.params.roomId,
          userId: req.user.userId,
          targetUserId,
          reason,
        });
        return res.status(200).json(data);
      }
      const result = await gameServer.commands.execute({
        command: "KICK_PLAYER",
        userId: req.user.userId,
        roomId: req.params.roomId,
        payload: { targetUserId, reason },
      });
      if (result.ok) {
        // Golden shape (confirmed from RoomCommandHandler.#kickPlayer):
        // { roomId, kickedUserId }  (NOT kicked: true)
        return res.status(200).json({ ...result.data });
      }
      const errCode = result.error?.code ?? "E9001";
      return res.status(statusOf(errCode)).json({ code: errCode });
    } catch (error) {
      return errorResponse(res, error);
    }
  });

  // GET /api/commands/:requestId
  //   → 404 E5006  (COMMAND_REQUEST_NOT_FOUND) when missing, or deferred result if gameServerClient tracks it.
  app.get("/api/commands/:requestId", auth, async (req, res) => {
    try {
      if (gameServerClient) {
        const result = await gameServerClient.getCommandResult(req.params.requestId, req.user.userId);
        if (result) {
          if (result.status === "pending") return res.status(202).json(result);
          if (!result.ok) return res.status(statusOf(result.error?.code ?? "E9001")).json({ code: result.error?.code ?? "E9001" });
          return res.status(200).json({ requestId: result.requestId, ...result.data });
        }
      }
      return res
        .status(Errors.COMMAND_REQUEST_NOT_FOUND.status)
        .json({ code: Errors.COMMAND_REQUEST_NOT_FOUND.code });
    } catch (error) {
      return errorResponse(res, error);
    }
  });

  // ── /__dev/* ──────────────────────────────────────────────────────────────

  // GET /__dev/config.json
  app.get("/__dev/config.json", (_req, res) => {
    return res.status(200).json({
      devLogin: true,
      users: FAKE_USERS.map(({ id, name }) => ({ id, name })),
      ...extraConfig,
    });
  });

  // GET /__dev/events  (SSE — same CORS headers already set by middleware)
  app.get("/__dev/events", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    // Keep the connection alive; future events can be emitted by the caller.
    const hb = setInterval(() => res.write(": heartbeat\n\n"), 15_000);
    req.on("close", () => clearInterval(hb));
  });

  // ── Catch-all for all other /api/* routes ────────────────────────────────
  app.use("/api", (_req, res) => unsupported(res));

  return app;
}
