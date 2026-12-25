import crypto from "node:crypto";
import os from "node:os";
import { AppError, Errors } from "@game-portal/errors";
import { createRedisClient } from "@game-portal/data/dbAcessScripts/redisClient.js";
import { MemoryRoomStore } from "@game-portal/data/memory/MemoryRoomStore.js";
import { MemoryWsTickets } from "@game-portal/data/memory/MemoryWsTickets.js";
import { MemoryReconnectTokens } from "@game-portal/data/memory/MemoryReconnectTokens.js";
import { RedisRoomManager } from "@game-portal/data/redis/RedisRoomManager.js";
import { StreamConsumer } from "@game-portal/data/streams/StreamConsumer.js";
import { GameServerCommandClient } from "../../../../apps/api/src/services/GameServerCommandClient.js";
import { createGameServer } from "../../../../apps/game-server/src/createGameServer.js";
import { createMemoryBus } from "../../../../apps/game-server/src/bus/MemoryBus.js";
import { resolveBindAndPublicHost, resolvePort } from "../network/ports.js";
import { createCatalogFromManifest, readManifestInput } from "./manifestCatalog.js";
import { createInternalBridgeHandler } from "./internalBridge.js";
import { createDelayController } from "../middleware/delayControl.js";
import { MemoryCommandStream } from "../stores/MemoryCommandStream.js";
import { ObservableStreamPublisher } from "../stores/ObservableStreamPublisher.js";

class BridgeStreamConsumer extends StreamConsumer {
  constructor({ redis, stream, group, startId = "$", handler }) {
    super({ redis, stream, group, startId, blockMs: 500 });
    this.handler = handler;
  }

  async handle(event, messageId) {
    await this.handler(this.stream, event, messageId);
  }
}

/**
 * Start an independent Game-Server Main layer (WebSocket gateway + RoomManager + Reconnection + Bus + Control Bridge).
 * Works with either in-memory stores (`store: "memory"`) or Redis Streams + Pub/Sub (`store: "redis"`).
 */
export async function startGameServerLayer({
  manifestPath,
  gameDir,
  catalogUtils = null,
  store = "memory",
  redisUrl = null,
  busRedisUrl = null,
  port = 4310,
  autoPort = false,
  bind = null,
  lan = false,
  publicWsUrl = null,
  machineId = null,
  workerId = null,
  wsAuthSecret = null,
  delayMs = 0,
  delayController = null,
  bus = null,
  roomStore = null,
  wsTickets = null,
  reconnectTokens = null,
  publisher = null,
  commandStream = null,
  enableBridge = true,
  bridgeToken = null,
  avoidPorts = new Set(),
} = {}) {
  process.env.CONFIG_ENV_FILE ??= "none";
  if (!["memory", "redis"].includes(store)) {
    throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, { field: "store", value: store });
  }
  if (store === "redis" && !redisUrl) {
    throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, {
      field: "redisUrl",
      reason: "store=redis requires --redis-url",
    });
  }
  if (enableBridge && (lan || bind === "0.0.0.0") && !bridgeToken) {
    throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, {
      field: "bridgeToken",
      reason: "Exposing the API bridge over LAN or 0.0.0.0 requires --bridge-token (or pass --no-bridge)",
    });
  }

  let resolvedCatalog = catalogUtils;
  if (!resolvedCatalog) {
    const input = manifestPath ?? gameDir;
    if (!input) {
      throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, { field: "manifest/gameDir" });
    }
    const { manifest } = await readManifestInput(input);
    resolvedCatalog = createCatalogFromManifest(manifest);
  }

  const { bindHost, advertisedHost } = resolveBindAndPublicHost({ bind, lan });
  const resolvedMachineId = machineId ?? (store === "redis" ? `${os.hostname()}-${process.pid}` : "devkit");
  const resolvedPort = await resolvePort(port, { host: bindHost, auto: autoPort, avoid: avoidPorts });
  const resolvedPublicWsUrl = publicWsUrl ?? `ws://${advertisedHost}:${resolvedPort}`;

  let gameServer = null;
  const resolvedRoomStore = store === "memory" ? (roomStore ?? new MemoryRoomStore()) : undefined;
  const resolvedWsTickets = store === "memory" ? (wsTickets ?? new MemoryWsTickets()) : undefined;
  const resolvedReconnectTokens = store === "memory" ? (reconnectTokens ?? new MemoryReconnectTokens()) : undefined;
  const resolvedPublisher = store === "memory" ? (publisher ?? new ObservableStreamPublisher()) : publisher;
  const resolvedBusPair =
    store === "memory"
      ? bus
        ? { main: bus, worker: null }
        : createMemoryBus({ machineId: resolvedMachineId, workerId: workerId ?? "worker-0" })
      : null;

  const bridgeClosers = [];
  let redisBridgeCmd = null;
  let redisBridgeBase = null;
  let redisBridgeReader = null;

  const resolvedCommandStream = (() => {
    if (commandStream) return commandStream;
    if (store === "memory") {
      return enableBridge ? new MemoryCommandStream({ roomStore: resolvedRoomStore }) : null;
    }
    if (!enableBridge) return null;
    return {
      async send(cmd) {
        if (!redisBridgeCmd) {
          redisBridgeBase = createRedisClient(redisUrl, "bridge-cmd-pub");
          redisBridgeReader = createRedisClient(redisUrl, "bridge-cmd-sub");
          redisBridgeCmd = new GameServerCommandClient({
            redis: redisBridgeBase,
            reader: redisBridgeReader,
            roomStateRepo: new RedisRoomManager(redisBridgeBase),
            waitMs: 5000,
          });
          redisBridgeCmd.start();
        }
        return redisBridgeCmd.send(cmd);
      },
      async getResult(requestId, userId) {
        return redisBridgeCmd ? redisBridgeCmd.getResult(requestId, userId) : null;
      },
    };
  })();

  if (store === "memory" && resolvedCommandStream && resolvedRoomStore) {
    resolvedCommandStream.setRoomStore?.(resolvedRoomStore);
  }

  const subscribeEvents = async (streams, onEvent) => {
    if (resolvedPublisher?.subscribe) {
      const unsubs = streams.map((stream) =>
        resolvedPublisher.subscribe(stream, (payload, id, actualStream) => onEvent(actualStream, payload, id)),
      );
      return () => {
        for (const fn of unsubs) fn();
      };
    }
    if (store === "redis") {
      const known = ["game.finished", "match.completed", "score.submitted", "session.events"];
      const targets = streams.includes("*") ? known : streams;
      const conn = createRedisClient(redisUrl, `bridge-sse-${crypto.randomUUID().slice(0, 6)}`);
      const group = `devkit-bridge-sse-${crypto.randomUUID().slice(0, 8)}`;
      const consumers = targets.map(
        (stream) => new BridgeStreamConsumer({ redis: conn, stream, group, handler: onEvent }),
      );
      await Promise.all(consumers.map((c) => c.start()));
      const close = async () => {
        await Promise.all(consumers.map((c) => c.stop().catch(() => {})));
        conn.disconnect();
      };
      bridgeClosers.push(close);
      return close;
    }
    return () => {};
  };

  const bridgeHandler = enableBridge
    ? createInternalBridgeHandler({
        getGameServer: () => gameServer,
        commandStream: resolvedCommandStream,
        subscribeEvents,
        wsAuthSecret,
        bridgeToken,
      })
    : undefined;

  const delay = delayController ?? createDelayController({ delayMs });
  const deps =
    store === "redis"
      ? {
          catalogUtils: resolvedCatalog,
          wrapSocket: (ws) => delay.wrapSocket(ws),
          ...(publisher ? { publisher } : {}),
          ...(bridgeHandler ? { onHttpRequest: bridgeHandler } : {}),
        }
      : {
          bus: resolvedBusPair.main,
          roomStore: resolvedRoomStore,
          wsTickets: resolvedWsTickets,
          reconnectTokens: resolvedReconnectTokens,
          publisher: resolvedPublisher,
          catalogUtils: resolvedCatalog,
          wrapSocket: (ws) => delay.wrapSocket(ws),
          ...(bridgeHandler ? { onHttpRequest: bridgeHandler } : {}),
        };

  gameServer = createGameServer(
    {
      port: resolvedPort,
      host: bindHost,
      machineId: resolvedMachineId,
      publicWsUrl: resolvedPublicWsUrl,
      ...(workerId ? { workerId } : {}),
      wsAuthSecret,
      transportMode: "websocket",
      watchTransportConfig: false,
      ...(store === "redis" ? { REDIS_URL: redisUrl, BUS_REDIS_URL: busRedisUrl ?? redisUrl } : {}),
    },
    deps,
  );

  await gameServer.start();
  if (store === "memory" && resolvedCommandStream) {
    resolvedCommandStream.registerMachine?.(resolvedMachineId, gameServer.commands);
  }

  return {
    role: "game-server",
    store,
    machineId: resolvedMachineId,
    host: bindHost,
    port: gameServer.port,
    wsUrl: gameServer.wsUrl,
    bridgeUrl: enableBridge ? `http://${advertisedHost}:${gameServer.port}` : null,
    delayController: delay,
    gameServer,
    workerBus: resolvedBusPair?.worker ?? null,
    publisher: resolvedPublisher ?? null,
    commandStream: resolvedCommandStream ?? null,
    async stop() {
      bridgeHandler?.closeStreams?.();
      await Promise.all(bridgeClosers.splice(0).map((fn) => fn().catch(() => {})));
      await redisBridgeCmd?.stop?.();
      redisBridgeReader?.disconnect?.();
      redisBridgeBase?.disconnect?.();
      await gameServer.stop();
    },
  };
}
