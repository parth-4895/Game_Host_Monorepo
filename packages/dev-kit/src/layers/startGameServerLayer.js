import os from "node:os";
import { AppError, Errors } from "@game-portal/errors";
import { MemoryRoomStore } from "@game-portal/data/memory/MemoryRoomStore.js";
import { MemoryWsTickets } from "@game-portal/data/memory/MemoryWsTickets.js";
import { MemoryReconnectTokens } from "@game-portal/data/memory/MemoryReconnectTokens.js";
import { createGameServer } from "../../../../apps/game-server/src/createGameServer.js";
import { createMemoryBus } from "../../../../apps/game-server/src/bus/MemoryBus.js";
import { resolveBindAndPublicHost, resolvePort } from "../network/ports.js";
import {
  createCatalogFromManifest,
  readManifestInput,
} from "./manifestCatalog.js";
import { createInternalBridgeHandler } from "./internalBridge.js";
import { createDelayController } from "../middleware/delayControl.js";
import { MemoryCommandStream } from "../stores/MemoryCommandStream.js";
import { ObservableStreamPublisher } from "../stores/ObservableStreamPublisher.js";

/**
 * Start an independent Game-Server Main layer (WebSocket gateway + RoomManager + Reconnection + Bus).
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
  enableBridge = false,
  bridgeToken = null,
  avoidPorts = new Set(),
} = {}) {
  process.env.CONFIG_ENV_FILE ??= "none";
  if (!["memory", "redis"].includes(store)) {
    throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, {
      field: "store",
      value: store,
    });
  }
  if (store === "redis" && !redisUrl) {
    throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, {
      field: "redisUrl",
      reason: "store=redis requires --redis-url",
    });
  }

  let resolvedCatalog = catalogUtils;
  if (!resolvedCatalog) {
    const input = manifestPath ?? gameDir;
    if (!input)
      throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, {
        field: "manifest/gameDir",
      });
    const { manifest } = await readManifestInput(input);
    resolvedCatalog = createCatalogFromManifest(manifest);
  }

  const { bindHost, advertisedHost } = resolveBindAndPublicHost({ bind, lan });
  const resolvedMachineId =
    machineId ??
    (store === "redis" ? `${os.hostname()}-${process.pid}` : "devkit");
  const resolvedPort = await resolvePort(port, {
    host: bindHost,
    auto: autoPort,
    avoid: avoidPorts,
  });
  const resolvedPublicWsUrl =
    publicWsUrl ?? `ws://${advertisedHost}:${resolvedPort}`;

  let gameServer = null;
  const resolvedRoomStore =
    store === "memory" ? (roomStore ?? new MemoryRoomStore()) : undefined;
  const resolvedWsTickets =
    store === "memory" ? (wsTickets ?? new MemoryWsTickets()) : undefined;
  const resolvedReconnectTokens =
    store === "memory"
      ? (reconnectTokens ?? new MemoryReconnectTokens())
      : undefined;
  const resolvedPublisher =
    store === "memory"
      ? (publisher ?? new ObservableStreamPublisher())
      : publisher;
  const resolvedBusPair =
    store === "memory"
      ? bus
        ? { main: bus, worker: null }
        : createMemoryBus({
            machineId: resolvedMachineId,
            workerId: "worker-0",
          })
      : null;
  const resolvedCommandStream =
    store === "memory"
      ? (commandStream ??
        (enableBridge
          ? new MemoryCommandStream({ roomStore: resolvedRoomStore })
          : null))
      : commandStream;

  if (store === "memory" && resolvedCommandStream && resolvedRoomStore) {
    resolvedCommandStream.setRoomStore?.(resolvedRoomStore);
  }

  const onHttpRequest =
    enableBridge && resolvedCommandStream
      ? createInternalBridgeHandler({
          getGameServer: () => gameServer,
          commandStream: resolvedCommandStream,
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
          ...(onHttpRequest ? { onHttpRequest } : {}),
        }
      : {
          bus: resolvedBusPair.main,
          roomStore: resolvedRoomStore,
          wsTickets: resolvedWsTickets,
          reconnectTokens: resolvedReconnectTokens,
          publisher: resolvedPublisher,
          catalogUtils: resolvedCatalog,
          wrapSocket: (ws) => delay.wrapSocket(ws),
          ...(onHttpRequest ? { onHttpRequest } : {}),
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
      ...(store === "redis"
        ? { REDIS_URL: redisUrl, BUS_REDIS_URL: busRedisUrl ?? redisUrl }
        : {}),
    },
    deps,
  );

  await gameServer.start();
  if (store === "memory" && resolvedCommandStream) {
    resolvedCommandStream.registerMachine(
      resolvedMachineId,
      gameServer.commands,
    );
  }

  return {
    role: "game-server",
    store,
    machineId: resolvedMachineId,
    host: bindHost,
    port: gameServer.port,
    wsUrl: gameServer.wsUrl,
    bridgeUrl: enableBridge
      ? `http://${advertisedHost}:${gameServer.port}`
      : null,
    delayController: delay,
    gameServer,
    workerBus: resolvedBusPair?.worker ?? null,
    publisher: resolvedPublisher ?? null,
    commandStream: resolvedCommandStream ?? null,
    stop: () => gameServer.stop(),
  };
}
