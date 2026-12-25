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
 * to control an independent Game-Server + Worker over memory, an HTTP/SSE bridge, or Redis.
 */
export function createGameServerClient({
  mode,
  url = null,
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
  const inferredBridge = bridgeUrl ?? (typeof url === "string" && /^https?:\/\//i.test(url) ? url : null);
  const inferredRedisUrl = redisUrl ?? (typeof url === "string" && /^rediss?:\/\//i.test(url) ? url : null);
  const resolvedMode = mode ?? (inferredBridge ? "http" : redis || inferredRedisUrl ? "redis" : "memory");

  let ownRedis = null;
  let ownReader = null;
  let ownCommandClient = commandStream;
  let resolvedRoomStore = roomStore ?? gameServer?.roomStore ?? null;
  let resolvedWsTickets = wsTickets ?? gameServer?.wsTickets ?? null;
  let resolvedPublisher = streamPublisher ?? null;
  const consumers = [];
  const sseAborts = new Set();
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
    const base = redis ?? new Redis(inferredRedisUrl, { maxRetriesPerRequest: 3 });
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
    for (const ctrl of [...sseAborts]) ctrl.abort();
    sseAborts.clear();
    await Promise.all(consumers.splice(0).map((c) => c.stop().catch(() => {})));
    await ownCommandClient?.stop?.();
    ownReader?.disconnect?.();
    ownRedis?.disconnect?.();
  }

  async function bridgeCall(method, route, body) {
    const res = await fetch(`${inferredBridge.replace(/\/$/, "")}${route}`, {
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

  function startSseSubscription(stream, handler) {
    const controller = new AbortController();
    sseAborts.add(controller);
    const endpoint = `${inferredBridge.replace(/\/$/, "")}/bridge/v1/events?streams=${encodeURIComponent(stream)}`;
    const headers = bridgeToken ? { authorization: `Bearer ${bridgeToken}` } : {};
    const decoder = new TextDecoder();

    let readyResolve;
    let readyReject;
    const readyPromise = new Promise((resolve, reject) => {
      readyResolve = resolve;
      readyReject = reject;
    });
    let settled = false;

    (async () => {
      while (!controller.signal.aborted) {
        try {
          const res = await fetch(endpoint, { headers, signal: controller.signal });
          if (!res.ok) {
            const err = new Error(`Bridge SSE returned HTTP ${res.status}`);
            if (!settled) {
              settled = true;
              readyReject(err);
              return;
            }
            throw err;
          }
          if (!settled) {
            settled = true;
            readyResolve();
          }
          const reader = res.body?.getReader();
          if (!reader) return;
          let buffer = "";
          while (!controller.signal.aborted) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let boundary;
            while ((boundary = buffer.indexOf("\n\n")) !== -1) {
              const block = buffer.slice(0, boundary);
              buffer = buffer.slice(boundary + 2);
              const dataLines = [];
              let evName = stream;
              let evId = null;
              for (const line of block.split(/\r?\n/)) {
                if (!line || line.startsWith(":")) continue;
                if (line.startsWith("id:")) evId = line.slice(3).trim();
                else if (line.startsWith("event:")) evName = line.slice(6).trim();
                else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
              }
              if (!dataLines.length) continue;
              const parsed = JSON.parse(dataLines.join("\n"));
              await handler(parsed.payload ?? parsed, parsed.id ?? evId, parsed.stream ?? evName);
            }
          }
        } catch (err) {
          if (controller.signal.aborted) break;
          if (!settled) {
            settled = true;
            readyReject(err);
            return;
          }
          await new Promise((r) => setTimeout(r, 250));
        }
      }
    })();

    const stopSub = () => {
      controller.abort();
      sseAborts.delete(controller);
    };
    unsubs.push(stopSub);
    return readyPromise.then(() => stopSub);
  }

  async function mintJoinUrl({ roomId, userId, wsUrl: explicitWsUrl = null, ttlSec = 20, validate = true }) {
    let targetWsUrl = explicitWsUrl ?? wsUrl;
    if (validate && resolvedRoomStore) {
      const room = await resolvedRoomStore.getRoom(roomId);
      validateRoomJoin(room, userId);
      targetWsUrl = room.wsUrl ?? targetWsUrl;
    } else if (validate && resolvedMode === "http") {
      const room = await bridgeCall("GET", `/bridge/v1/rooms/${encodeURIComponent(roomId)}`);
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
      return bridgeCall("POST", `/bridge/v1/rooms/${encodeURIComponent(roomId)}/ticket`, { userId, ttlSec });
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
      return bridgeCall("POST", "/bridge/v1/commands", { command, userId, roomId, payload, requestId });
    }
    const res = await ownCommandClient.send({ command, userId, roomId, payload, requestId });
    return assertCommandOk(res);
  }

  return {
    mode: resolvedMode,
    bridgeUrl: inferredBridge,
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

    async health() {
      if (resolvedMode === "http") return bridgeCall("GET", "/bridge/v1/health");
      if (gameServer?.health) return gameServer.health();
      return { status: "ok", mode: resolvedMode };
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
        return bridgeCall("GET", `/bridge/v1/commands/${encodeURIComponent(requestId)}?userId=${encodeURIComponent(userId)}`);
      }
      return ownCommandClient.getResult(requestId, userId);
    },

    async onEvent(stream, handler, { group = `devkit-client-${crypto.randomUUID().slice(0, 8)}`, startId = "$" } = {}) {
      if (resolvedMode === "http") {
        return startSseSubscription(stream, handler);
      }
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
      throw new Error(`onEvent over mode "${resolvedMode}" requires http, redis, or an in-process publisher`);
    },
  };
}
