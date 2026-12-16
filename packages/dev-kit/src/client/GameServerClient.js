import crypto from "node:crypto";
import { AppError, Errors } from "@game-portal/errors";
import { validateRoomJoin } from "@game-portal/data/rooms/validateRoomJoin.js";
import { RedisRoomManager } from "@game-portal/data/redis/RedisRoomManager.js";
import { RedisWsTokenVerifierRepo } from "@game-portal/data/redis/RedisWsTokenVerifierRepo.js";
import { StreamConsumer } from "@game-portal/data/streams/StreamConsumer.js";
import { GameServerCommandClient } from "../../../../apps/api/src/services/GameServerCommandClient.js";
import { signWsJoinToken } from "../auth/wsJwt.js";
import { MemoryCommandStream } from "../stores/MemoryCommandStream.js";
import { ObservableStreamPublisher } from "../stores/ObservableStreamPublisher.js";

function assertCommandOk(result) {
  if (result.status === "pending") {
    const err = new AppError(Errors.COMMAND_FAILED, { requestId: result.requestId, pending: true });
    err.requestId = result.requestId;
    throw err;
  }
  if (!result.ok) {
    throw new AppError(
      Object.values(Errors).find((e) => e.code === result.error?.code) ?? Errors.COMMAND_FAILED,
      { requestId: result.requestId, reason: result.error?.reason },
    );
  }
  return result.data;
}

class CallbackStreamConsumer extends StreamConsumer {
  constructor({ redis, stream, group, startId = "$", handler }) {
    super({ redis, stream, group, startId, blockMs: 500 });
    this.handler = handler;
  }

  async handle(event, messageId) {
    await this.handler(event, messageId, this.stream);
  }
}

/**
 * Lightweight connector for any developer's API server (any routes, any auth, any database)
 * to control an independent Game-Server + Worker over memory, a local HTTP bridge, or Redis.
 */
export function createGameServerClient({
  mode,
  wsAuthSecret = null,
  wsUrl = null,
  gameServer = null,
  commandStream = null,
  roomStore = null,
  wsTickets = null,
  streamPublisher = null,
  bridgeUrl = null,
  bridgeToken = null,
  redis = null,
  redisUrl = null,
  commandWaitMs = 5000,
} = {}) {
  const resolvedMode = mode ?? (bridgeUrl ? "http" : redis || redisUrl ? "redis" : "memory");
  let ownRedis = null;
  let ownReader = null;
  let ownCommandClient = commandStream;
  let resolvedRoomStore = roomStore ?? gameServer?.roomStore ?? null;
  let resolvedWsTickets = wsTickets ?? gameServer?.wsTickets ?? null;
  let resolvedPublisher = streamPublisher ?? null;
  const consumers = [];
  const unsubs = [];
  let started = false;

  if (resolvedMode === "memory" && gameServer && !ownCommandClient) {
    ownCommandClient = new MemoryCommandStream({ roomStore: resolvedRoomStore });
    ownCommandClient.registerMachine(gameServer.roomManager?.machineId ?? "devkit", gameServer.commands);
  }
  if (resolvedMode === "memory" && !resolvedPublisher) {
    resolvedPublisher = new ObservableStreamPublisher();
  }

  async function initRedisDeps() {
    if (resolvedMode !== "redis" || ownCommandClient) return;
    const Redis = (await import("ioredis")).default;
    const base = redis ?? new Redis(redisUrl, { maxRetriesPerRequest: 3 });
    if (!redis) ownRedis = base;
    ownReader = base.duplicate();
    resolvedRoomStore ??= new RedisRoomManager(base);
    resolvedWsTickets ??= new RedisWsTokenVerifierRepo(base);
    ownCommandClient = new GameServerCommandClient({
      redis: base,
      reader: ownReader,
      roomStateRepo: resolvedRoomStore,
      waitMs: commandWaitMs,
    });
  }

  async function start() {
    if (started) return;
    if (resolvedMode === "redis") {
      await initRedisDeps();
      ownCommandClient.start();
    } else if (resolvedMode === "memory") {
      ownCommandClient?.start?.();
    }
    started = true;
  }

  async function stop() {
    started = false;
    while (unsubs.length) unsubs.pop()();
    await Promise.all(consumers.splice(0).map((c) => c.stop().catch(() => {})));
    await ownCommandClient?.stop?.();
    ownReader?.disconnect?.();
    ownRedis?.disconnect?.();
  }

  async function bridgeCall(method, route, body) {
    const res = await fetch(`${bridgeUrl.replace(/\/$/, "")}${route}`, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(bridgeToken ? { authorization: `Bearer ${bridgeToken}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const errEntry = Object.values(Errors).find((e) => e.code === data.code) ?? Errors.COMMAND_FAILED;
      throw new AppError(errEntry, data);
    }
    return data;
  }

  async function mintJoinUrl({ roomId, userId, wsUrl: explicitWsUrl = null, ttlSec = 20, validate = true }) {
    let targetWsUrl = explicitWsUrl ?? wsUrl;
    if (validate && resolvedRoomStore) {
      const room = await resolvedRoomStore.getRoom(roomId);
      validateRoomJoin(room, userId);
      targetWsUrl = room.wsUrl ?? targetWsUrl;
    } else if (validate && resolvedMode === "http") {
      const room = await bridgeCall("GET", `/__internal/rooms/${encodeURIComponent(roomId)}`);
      validateRoomJoin(room, userId);
      targetWsUrl = room.wsUrl ?? targetWsUrl;
    }

    if (wsAuthSecret) {
      if (!targetWsUrl) {
        throw new AppError(Errors.ROOM_NOT_ROUTABLE, { roomId, reason: "missing wsUrl" });
      }
      const token = signWsJoinToken({ secret: wsAuthSecret, userId, roomId, ttlSec });
      return { roomId, wsUrl: targetWsUrl, token, wsAuthUrl: `${targetWsUrl}/ws?token=${token}` };
    }

    if (resolvedMode === "http") {
      return bridgeCall("POST", `/__internal/rooms/${encodeURIComponent(roomId)}/ticket`, { userId, ttlSec });
    }
    if (!resolvedWsTickets || !targetWsUrl) {
      throw new AppError(Errors.WS_TICKET_INVALID, { reason: "Configure wsAuthSecret or wsTickets" });
    }
    const token = crypto.randomBytes(32).toString("hex");
    await resolvedWsTickets.saveToken(userId, roomId, token, ttlSec);
    return { roomId, wsUrl: targetWsUrl, token, wsAuthUrl: `${targetWsUrl}/ws?token=${token}` };
  }

  async function sendCommand({ command, userId, roomId = null, payload = {}, requestId }) {
    if (!started) await start();
    if (resolvedMode === "http") {
      return bridgeCall("POST", "/__internal/commands", { command, userId, roomId, payload, requestId });
    }
    const res = await ownCommandClient.send({ command, userId, roomId, payload, requestId });
    return assertCommandOk(res);
  }

  return {
    mode: resolvedMode,
    start,
    stop,
    get publisher() {
      return resolvedPublisher;
    },
    get roomStore() {
      return resolvedRoomStore;
    },
    get commandClient() {
      return ownCommandClient;
    },

    async createRoom({ gameId, userId, settings, expectedReleaseId, requestId, ttlSec = 20 }) {
      const room = await sendCommand({
        command: "CREATE_ROOM",
        userId,
        payload: { gameId, settings, ...(expectedReleaseId ? { expectedReleaseId } : {}) },
        requestId,
      });
      const join = await mintJoinUrl({ roomId: room.roomId, userId, wsUrl: room.wsUrl, ttlSec, validate: false });
      return { ...room, token: join.token, wsAuthUrl: join.wsAuthUrl };
    },

    mintJoinUrl,
    issueTicket: mintJoinUrl,

    signWsJoinToken({ userId, roomId, ttlSec = 20, extra = {} }) {
      return signWsJoinToken({ secret: wsAuthSecret, userId, roomId, ttlSec, extra });
    },

    leaveRoom({ roomId, userId, requestId }) {
      return sendCommand({ command: "LEAVE_ROOM", userId, roomId, payload: {}, requestId });
    },

    kickPlayer({ roomId, userId, targetUserId, reason, requestId }) {
      return sendCommand({ command: "KICK_PLAYER", userId, roomId, payload: { targetUserId, reason }, requestId });
    },

    deleteRoom({ roomId, userId, requestId }) {
      return sendCommand({ command: "DELETE_ROOM", userId, roomId, payload: {}, requestId });
    },

    runAsync({ command, userId, payload, requestId }) {
      return sendCommand({ command, userId, payload, requestId });
    },

    async getCommandResult(requestId, userId) {
      if (!started) await start();
      if (resolvedMode === "http") {
        return bridgeCall("GET", `/__internal/commands/${encodeURIComponent(requestId)}?userId=${encodeURIComponent(userId)}`);
      }
      return ownCommandClient.getResult(requestId, userId);
    },

    async onEvent(stream, handler, { group = `devkit-client-${crypto.randomUUID().slice(0, 8)}`, startId = "$" } = {}) {
      if (resolvedMode === "memory" || resolvedPublisher) {
        if (typeof resolvedPublisher?.subscribe !== "function") {
          throw new Error("Memory event subscription requires ObservableStreamPublisher");
        }
        const unsub = resolvedPublisher.subscribe(stream, handler);
        unsubs.push(unsub);
        return unsub;
      }
      if (resolvedMode === "redis") {
        await initRedisDeps();
        const consumer = new CallbackStreamConsumer({
          redis: ownRedis ?? redis,
          stream,
          group,
          startId,
          handler,
        });
        await consumer.start();
        consumers.push(consumer);
        return () => consumer.stop();
      }
      throw new Error(`onEvent over mode "${resolvedMode}" requires Redis or an in-process publisher`);
    },
  };
}
