// Clean-room in-memory async & singleplayer services and Express routers for @parthgoyal123/dev-kit.
// Implements the documented public API shapes with zero production backend imports.
import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { DevKitError, ErrorDefs } from "./errors.js";
import { LocalPluginLoader } from "./pluginContext.js";
import { MemoryDevRedis } from "../devApi/MemoryDevRedis.js";
import { FAKE_USERS } from "../devApi/fakeUsers.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_TTL_MS = 6 * 60 * 60 * 1000;
const METADATA_MAX_BYTES = 4096;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export class LocalSessionError extends Error {
  constructor(message, code, status = 400) {
    super(message);
    this.name = "SessionError";
    this.code = code;
    this.status = status;
  }
}

export class LocalAsyncGameError extends Error {
  constructor(message, code = "ASYNC_GAME_ERROR", status = 400) {
    super(message);
    this.name = "AsyncGameError";
    this.code = code;
    this.status = status;
  }
}

const ASYNC_ERROR_STATUS = {
  GAME_ID_INVALID: 400,
  GAME_TYPE_INVALID: 400,
  PLAYER_COUNT_INVALID: 400,
  NOT_FRIENDS: 403,
  NOT_YOUR_TURN: 403,
  GAME_NOT_FOUND: 404,
  MATCH_NOT_FOUND: 404,
  USER_NOT_FOUND: 404,
  STALE_STATE: 409,
  INVALID_MOVE: 409,
};

function validateScore(leaderboardType, score, metadata) {
  if (typeof score !== "number" || !Number.isFinite(score)) {
    throw new LocalSessionError("score must be a finite number", "INVALID_SCORE", 400);
  }
  if (leaderboardType !== "score" && score < 0) {
    throw new LocalSessionError(`A ${leaderboardType} value cannot be negative`, "INVALID_SCORE", 400);
  }
  if (metadata === undefined) return;
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) {
    throw new LocalSessionError("metadata must be a plain object", "INVALID_METADATA", 400);
  }
  if (Object.keys(metadata).some((k) => FORBIDDEN_KEYS.has(k))) {
    throw new LocalSessionError("metadata contains forbidden keys", "INVALID_METADATA", 400);
  }
  if (JSON.stringify(metadata).length > METADATA_MAX_BYTES) {
    throw new LocalSessionError("metadata is larger than 4KB", "INVALID_METADATA", 413);
  }
}

function nextActiveTurn(plugin, state, playerIds, resignedIds, previousTurnUserId) {
  if (typeof plugin.getCurrentTurn === "function") {
    const t = plugin.getCurrentTurn(state);
    if (t) return t;
  }
  const active = playerIds.filter((id) => !resignedIds.includes(id));
  if (!active.length) return null;
  if (!previousTurnUserId) return active[0];
  const idx = active.indexOf(previousTurnUserId);
  return active[(idx + 1) % active.length];
}

function winnerIdsFromResult(win) {
  if (!win?.ended || !win.result) return [];
  if (Array.isArray(win.result.winnerIds)) return [...win.result.winnerIds];
  if (win.result.winnerId != null) return [win.result.winnerId];
  return [];
}

export class LocalAsyncProcessor {
  constructor({ gameLoader }) {
    this.gameLoader = gameLoader;
  }

  async createMatch({ gameId, playerIds, settings = {} }) {
    const game = await this.gameLoader.get(gameId);
    try {
      const state = game.plugin.getInitialState(playerIds, settings);
      const win = game.plugin.checkWinCondition(state);
      const currentTurnUserId = win?.ended ? null : nextActiveTurn(game.plugin, state, playerIds, [], null);
      const views = Object.fromEntries(
        playerIds.map((id) => [id, typeof game.plugin.getPlayerView === "function" ? game.plugin.getPlayerView(state, id) : state]),
      );
      return {
        gameVersion: game.manifest.version,
        state,
        views,
        currentTurnUserId,
        status: win?.ended ? "completed" : "active",
        winnerIds: winnerIdsFromResult(win),
        win,
      };
    } finally {
      game.dispose();
    }
  }

  async applyMove({ userId, match, move, expectedVersion }) {
    if (match.status !== "active") throw new DevKitError(ErrorDefs.ASYNC_MATCH_OVER);
    if (!match.playerIds.includes(userId) || match.resignedIds.includes(userId)) {
      throw new DevKitError(ErrorDefs.ASYNC_NOT_A_PLAYER);
    }
    if (match.version !== expectedVersion) throw new DevKitError(ErrorDefs.ASYNC_STALE_STATE);
    if (match.currentTurnUserId && match.currentTurnUserId !== userId) {
      throw new DevKitError(ErrorDefs.ASYNC_NOT_YOUR_TURN);
    }

    const game = await this.gameLoader.get(match.gameId, match.gameVersion);
    try {
      const parsed = game.validatePayload(move);
      if (!parsed.valid) {
        throw new DevKitError(ErrorDefs.INVALID_ACTION_PAYLOAD, {
          reason: parsed.issues.map((i) => i.message).join("; ") || "Invalid move payload",
        });
      }
      let applied;
      try {
        applied = game.plugin.applyAction(structuredClone(match.state), {
          actionId: `${match.matchId}:${match.version + 1}`,
          payload: parsed.data,
        }, userId);
      } catch (err) {
        if (err?.name === "InvalidActionError") {
          throw new DevKitError(ErrorDefs.INVALID_ACTION, { reason: err.message });
        }
        throw err;
      }

      const nextState = applied.newState;
      const win = game.plugin.checkWinCondition(nextState);
      const ended = Boolean(win?.ended);
      const nextTurn = ended ? null : nextActiveTurn(game.plugin, nextState, match.playerIds, match.resignedIds, userId);
      const view = typeof game.plugin.getPlayerView === "function" ? game.plugin.getPlayerView(nextState, userId) : nextState;

      return {
        fields: {
          state: nextState,
          version: match.version + 1,
          moveCount: match.moveCount + 1,
          currentTurnUserId: nextTurn,
          status: ended ? "completed" : "active",
          winnerIds: ended ? winnerIdsFromResult(win) : [],
        },
        view,
        events: applied.events ?? [],
        win,
      };
    } finally {
      game.dispose();
    }
  }

  async resign({ userId, match }) {
    if (match.status !== "active") throw new DevKitError(ErrorDefs.ASYNC_MATCH_OVER);
    if (!match.playerIds.includes(userId) || match.resignedIds.includes(userId)) {
      throw new DevKitError(ErrorDefs.ASYNC_NOT_A_PLAYER);
    }
    const game = await this.gameLoader.get(match.gameId, match.gameVersion);
    try {
      const resignedIds = [...match.resignedIds, userId];
      let nextState = structuredClone(match.state);
      let events = [];
      if (typeof game.plugin.onPlayerConnectionChange === "function") {
        const change = game.plugin.onPlayerConnectionChange(nextState, userId, "left");
        if (change) {
          nextState = change.newState;
          events = change.events ?? [];
        }
      }
      const win = game.plugin.checkWinCondition(nextState);
      const remaining = match.playerIds.filter((id) => !resignedIds.includes(id));
      const ended = Boolean(win?.ended) || remaining.length <= 1;
      const winnerIds = win?.ended ? winnerIdsFromResult(win) : remaining;
      const nextTurn = ended ? null : nextActiveTurn(game.plugin, nextState, match.playerIds, resignedIds, match.currentTurnUserId);
      const view = typeof game.plugin.getPlayerView === "function" ? game.plugin.getPlayerView(nextState, userId) : nextState;

      return {
        fields: {
          state: nextState,
          resignedIds,
          version: match.version + 1,
          currentTurnUserId: nextTurn,
          status: ended ? "completed" : "active",
          winnerIds: ended ? winnerIds : [],
        },
        view,
        events,
      };
    } finally {
      game.dispose();
    }
  }

  async getPlayerView(match, userId) {
    const game = await this.gameLoader.get(match.gameId, match.gameVersion);
    try {
      return typeof game.plugin.getPlayerView === "function"
        ? game.plugin.getPlayerView(structuredClone(match.state), userId)
        : structuredClone(match.state);
    } finally {
      game.dispose();
    }
  }
}

const CODE_TO_SDK_ASYNC = {
  E3011: "INVALID_MOVE",
  E3006: "INVALID_MOVE",
  E3007: "INVALID_MOVE",
  E3012: "STALE_STATE",
  E3013: "NOT_YOUR_TURN",
  E3014: "MATCH_NOT_FOUND",
};

function mapAsyncError(err) {
  const sdkCode = CODE_TO_SDK_ASYNC[err.code];
  if (sdkCode) return new LocalAsyncGameError(err.details?.reason ?? err.message, sdkCode, ASYNC_ERROR_STATUS[sdkCode] ?? 400);
  return err;
}

export function createLocalGameServices({ catalogUtils, gamesDir, now = () => Date.now() }) {
  const redis = new MemoryDevRedis({ now });
  const publisher = {
    events: [],
    async publish(stream, payload) {
      this.events.push({ stream, payload });
      return `local-${this.events.length}`;
    },
  };
  const loader = new LocalPluginLoader(catalogUtils, gamesDir, { contextOptions: { timeoutMs: 200 } });
  const asyncProcessor = new LocalAsyncProcessor({ gameLoader: loader });

  const asyncMatches = new Map();
  const sessions = new Map();
  const scores = new Map();
  const submissions = [];

  async function getManifest(gameId) {
    const entry = await catalogUtils.getGame(gameId).catch(() => null);
    if (!entry) return null;
    const version = entry.latestVersion ?? "1.0.0";
    return entry.versions?.[version]?.manifest ?? null;
  }

  function publicMatch(match, view) {
    return {
      matchId: match.matchId,
      gameId: match.gameId,
      status: match.status,
      playerIds: [...match.playerIds],
      resignedIds: [...match.resignedIds],
      winnerIds: [...match.winnerIds],
      currentTurnUserId: match.currentTurnUserId,
      state: structuredClone(view),
      version: match.version,
      moveCount: match.moveCount,
      createdAt: match.createdAt,
      updatedAt: match.updatedAt,
    };
  }

  const asyncGameService = {
    async listActive(userId, gameId) {
      const games = [];
      for (const m of asyncMatches.values()) {
        if (m.gameId === gameId && m.status === "active" && m.playerIds.includes(userId)) {
          games.push({
            matchId: m.matchId,
            gameId: m.gameId,
            status: m.status,
            playerIds: [...m.playerIds],
            resignedIds: [...m.resignedIds],
            winnerIds: [...m.winnerIds],
            currentTurnUserId: m.currentTurnUserId,
            version: m.version,
            moveCount: m.moveCount,
            createdAt: m.createdAt,
            updatedAt: m.updatedAt,
          });
        }
      }
      return { games };
    },

    async createMatch(userId, { gameId, opponentIds, settings = {} }) {
      const manifest = await getManifest(gameId);
      if (!manifest) throw new LocalAsyncGameError("Game not found", "GAME_NOT_FOUND", 404);
      if (manifest.executionModel !== "async") {
        throw new LocalAsyncGameError(`${manifest.displayName} is not an async game`, "GAME_TYPE_INVALID", 400);
      }
      const playerIds = [userId, ...opponentIds.filter((id) => id !== userId)];
      if (playerIds.length < manifest.playerConfig.minPlayers || playerIds.length > manifest.playerConfig.maxPlayers) {
        throw new LocalAsyncGameError("Invalid player count", "PLAYER_COUNT_INVALID", 400);
      }
      const knownIds = new Set(FAKE_USERS.map((u) => u.id));
      for (const opponentId of opponentIds) {
        if (!knownIds.has(opponentId)) throw new LocalAsyncGameError("Opponent not found", "USER_NOT_FOUND", 404);
      }

      const created = await asyncProcessor.createMatch({ gameId, playerIds, settings });
      const ts = new Date(now()).toISOString();
      const match = {
        matchId: randomUUID(),
        gameId,
        gameVersion: created.gameVersion,
        status: created.status,
        playerIds,
        resignedIds: [],
        winnerIds: created.winnerIds,
        currentTurnUserId: created.currentTurnUserId,
        state: structuredClone(created.state),
        version: 0,
        moveCount: 0,
        createdAt: ts,
        updatedAt: ts,
      };
      asyncMatches.set(match.matchId, match);
      if (match.status === "completed") {
        await publisher.publish("match.completed", { matchId: match.matchId, gameId, winnerIds: match.winnerIds });
      }
      return publicMatch(match, created.views[userId]);
    },

    async getMatch(userId, matchId) {
      if (typeof matchId !== "string" || !UUID_RE.test(matchId)) {
        throw new LocalAsyncGameError("Match not found", "MATCH_NOT_FOUND", 404);
      }
      const match = asyncMatches.get(matchId);
      if (!match || !match.playerIds.includes(userId)) {
        throw new LocalAsyncGameError("Match not found", "MATCH_NOT_FOUND", 404);
      }
      const view = await asyncProcessor.getPlayerView(match, userId);
      return publicMatch(match, view);
    },

    async submitMove(userId, matchId, { move, expectedVersion }) {
      if (typeof matchId !== "string" || !UUID_RE.test(matchId)) {
        throw new LocalAsyncGameError("Match not found", "MATCH_NOT_FOUND", 404);
      }
      const match = asyncMatches.get(matchId);
      if (!match || !match.playerIds.includes(userId)) {
        throw new LocalAsyncGameError("Match not found", "MATCH_NOT_FOUND", 404);
      }
      let result;
      try {
        result = await asyncProcessor.applyMove({ userId, match, move, expectedVersion });
      } catch (err) {
        throw mapAsyncError(err);
      }
      if (match.version !== expectedVersion) {
        throw new LocalAsyncGameError("State version changed", "STALE_STATE", 409);
      }
      Object.assign(match, result.fields, { updatedAt: new Date(now()).toISOString() });
      if (match.status === "completed") {
        await publisher.publish("match.completed", { matchId: match.matchId, gameId: match.gameId, winnerIds: match.winnerIds });
      }
      return publicMatch(match, result.view);
    },

    async resign(userId, matchId) {
      if (typeof matchId !== "string" || !UUID_RE.test(matchId)) {
        throw new LocalAsyncGameError("Match not found", "MATCH_NOT_FOUND", 404);
      }
      const match = asyncMatches.get(matchId);
      if (!match || !match.playerIds.includes(userId)) {
        throw new LocalAsyncGameError("Match not found", "MATCH_NOT_FOUND", 404);
      }
      let result;
      try {
        result = await asyncProcessor.resign({ userId, match });
      } catch (err) {
        throw mapAsyncError(err);
      }
      Object.assign(match, result.fields, { updatedAt: new Date(now()).toISOString() });
      if (match.status === "completed") {
        await publisher.publish("match.completed", { matchId: match.matchId, gameId: match.gameId, winnerIds: match.winnerIds });
      }
      return publicMatch(match, result.view);
    },
  };

  const sessionManager = {
    async start(userId, gameId) {
      const manifest = await getManifest(gameId);
      if (!manifest) throw new LocalSessionError("Game not found", "GAME_NOT_FOUND", 404);
      if (manifest.executionModel !== "singleplayer") {
        throw new LocalSessionError(`${manifest.displayName} is not a singleplayer game`, "GAME_TYPE_INVALID", 400);
      }
      const sessionId = randomUUID();
      const startedAt = now();
      sessions.set(sessionId, {
        userId,
        gameId,
        startedAt,
        expiresAt: startedAt + SESSION_TTL_MS,
        leaderboardType: manifest.leaderboardTypes[0],
      });
      return { sessionId, startedAt };
    },

    async end(userId, sessionId, { completed, score, metadata } = {}) {
      const session = sessions.get(sessionId);
      if (!session || session.userId !== userId || now() > session.expiresAt) {
        if (session && now() > session.expiresAt) sessions.delete(sessionId);
        throw new LocalSessionError("Session not found", "SESSION_NOT_FOUND", 404);
      }
      if (completed && score !== undefined) {
        validateScore(session.leaderboardType, score, metadata);
      }
      // Single-use claim
      sessions.delete(sessionId);

      const durationMs = Math.max(0, now() - session.startedAt);
      let scoreResult = null;
      if (completed && score !== undefined) {
        const submissionId = randomUUID();
        const submittedAt = now();
        submissions.push({
          id: submissionId,
          userId,
          gameId: session.gameId,
          leaderboardType: session.leaderboardType,
          value: score,
          sessionId,
          sessionDurationMs: durationMs,
          metadata: metadata ?? {},
          submittedAt: new Date(submittedAt).toISOString(),
        });
        const key = `${session.gameId}:${session.leaderboardType}:${userId}`;
        const prev = scores.get(key);
        const improved = prev === undefined || (session.leaderboardType === "time" ? score < prev : score > prev);
        const storedScore = improved ? score : prev;
        if (improved) scores.set(key, score);

        await publisher.publish("score.submitted", {
          submissionId,
          userId,
          gameId: session.gameId,
          leaderboardType: session.leaderboardType,
          value: score,
          sessionId,
          sessionDurationMs: durationMs,
          submittedAt,
        });
        scoreResult = { submissionId, storedScore, improved };
      }

      return { sessionId, durationMs, score: scoreResult };
    },
  };

  return { asyncGameService, asyncProcessor, sessionManager, publisher, redis, scores, submissions };
}

export function createLocalSingleplayerRouter({ sessionManager, authMiddleware }) {
  const router = Router();
  router.use(authMiddleware);

  router.post("/sessions", async (req, res) => {
    const { gameId } = req.body ?? {};
    if (typeof gameId !== "string" || !UUID_RE.test(gameId)) {
      return res.status(400).json({ error: "gameId must be a valid uuid", code: "GAME_ID_INVALID" });
    }
    try {
      return res.status(201).json(await sessionManager.start(req.user.userId, gameId));
    } catch (err) {
      if (err instanceof LocalSessionError || err?.name === "SessionError") {
        return res.status(err.status ?? 400).json({ error: err.message, code: err.code });
      }
      return res.status(500).json({ error: "Internal Server Error" });
    }
  });

  router.post("/sessions/:sessionId/end", async (req, res) => {
    const { completed, score, metadata } = req.body ?? {};
    if (typeof completed !== "boolean") {
      return res.status(400).json({ error: "completed must be a boolean", code: "INVALID_REQUEST" });
    }
    try {
      return res.json(await sessionManager.end(req.user.userId, req.params.sessionId, { completed, score, metadata }));
    } catch (err) {
      if (err instanceof LocalSessionError || err?.name === "SessionError") {
        return res.status(err.status ?? 400).json({ error: err.message, code: err.code });
      }
      return res.status(500).json({ error: "Internal Server Error" });
    }
  });

  return router;
}

const jsonUnder = (kb) =>
  z.unknown().refine((v) => {
    try { return JSON.stringify(v ?? null).length <= kb * 1024; }
    catch { return false; }
  }, `must be JSON under ${kb}KB`);

const ListQuery = z.object({ gameId: z.string().uuid() });
const CreateBody = z.object({
  gameId: z.string().uuid(),
  opponentIds: z.array(z.string().uuid()).min(1).max(7),
  settings: z.record(z.string(), z.unknown()).refine((v) => JSON.stringify(v).length <= 5 * 1024, "must be JSON under 5KB").optional(),
});
const MoveBody = z.object({
  move: jsonUnder(10),
  expectedVersion: z.number().int().nonnegative(),
});

export function createLocalAsyncGamesRouter({ asyncGameService, authMiddleware }) {
  const router = Router();
  router.use(authMiddleware);

  const handleError = (res, err) => {
    if (err instanceof LocalAsyncGameError || err?.name === "AsyncGameError") {
      return res.status(ASYNC_ERROR_STATUS[err.code] ?? err.status ?? 400).json({ error: err.message, code: err.code });
    }
    return res.status(500).json({ error: "Internal Server Error" });
  };

  router.get("/", async (req, res) => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: "Invalid query", code: "GAME_ID_INVALID" });
    try { return res.json(await asyncGameService.listActive(req.user.userId, parsed.data.gameId)); }
    catch (err) { return handleError(res, err); }
  });

  router.post("/", async (req, res) => {
    const parsed = CreateBody.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid request body", code: "INVALID_REQUEST" });
    try { return res.status(201).json(await asyncGameService.createMatch(req.user.userId, parsed.data)); }
    catch (err) { return handleError(res, err); }
  });

  router.get("/:matchId", async (req, res) => {
    try { return res.json(await asyncGameService.getMatch(req.user.userId, req.params.matchId)); }
    catch (err) { return handleError(res, err); }
  });

  router.post("/:matchId/moves", async (req, res) => {
    const parsed = MoveBody.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid move body", code: "INVALID_REQUEST" });
    try { return res.json(await asyncGameService.submitMove(req.user.userId, req.params.matchId, parsed.data)); }
    catch (err) { return handleError(res, err); }
  });

  router.post("/:matchId/resign", async (req, res) => {
    try { return res.json(await asyncGameService.resign(req.user.userId, req.params.matchId)); }
    catch (err) { return handleError(res, err); }
  });

  return router;
}
