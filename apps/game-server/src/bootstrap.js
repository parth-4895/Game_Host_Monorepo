// dependency wiring of the game-server main process
// the game-server owns no database: only redis (shared) and the machine local bus redis (in production)
// or in-memory stores and bus (in dev-kit / testing)
import { GameEventEmitter, StreamPublisher } from "@game-portal/data";
import { createRedisClient } from "@game-portal/data/dbAcessScripts/redisClient.js";
import { RedisRoomManager } from "@game-portal/data/redis/RedisRoomManager.js";
import { RedisRecconectToken } from "@game-portal/data/redis/RedisRecconectToken.js";
import { RedisWsTokenVerifierRepo } from "@game-portal/data/redis/RedisWsTokenVerifierRepo.js";
import { BusClient } from "./bus/BusClient.js";
import { channels } from "./bus/channels.js";
import { RoomCommandHandler } from "./commands/RoomCommandHandler.js";
import { StreamCommandConsumer } from "./commands/StreamCommandConsumer.js";
import { executeCommand } from "./commands/executeCommand.js";
import { CatalogUtils, loadCatalog } from "./gameCatalogScripts/catalogUtils.js";
import { ReleaseCatalog } from "./gameCatalogScripts/ReleaseCatalog.js";
import { MatchService } from "./rooms/MatchService.js";
import { RoomdbHandler } from "./rooms/RoomdbHandler.js";
import { RoomManager } from "./rooms/RoomManager.js";
import { ConnectionManager } from "./session/connectionManager.js";
import { ConnectionRegistry } from "./session/ConnectionRegistry.js";
import { ReconnectionManager } from "./session/ReconnectionManager.js";
import { HeartbeatManager } from "./socket/HeartbeatManager.js";
import { createRealtimeTransport } from "./transports/index.js";
import { MessageDispatcher } from "./socket/MessageDispatcher.js";
import { HandleMessage } from "./socket/messageHandlers/HandleMessage.js";
import { WorkerHealthMonitor } from "./workers/WorkerHealthMonitor.js";
import { WorkerResultReceiver } from "./workers/WorkerResultReceiver.js";
import { WorkerRouter } from "./workers/WorkerRouter.js";
import { MatchEventReporter } from "./events/MatchEventReporter.js";

// config: { REDIS_URL, BUS_REDIS_URL, MACHINE_ID, PUBLIC_WS_URL, catalog?, timings?, workerTimings?,
//          transportConfigFile?, watchTransportConfig? }
// deps: optional injected implementations: { roomStore, wsTickets, reconnectTokens, bus, publisher, catalogUtils? }
export function bootstrap(config, deps = {}) {
  const hasRedis = !(deps.bus && deps.roomStore);
  const redis = hasRedis ? createRedisClient(config.REDIS_URL, "main:data") : null;
  const busPub = hasRedis ? createRedisClient(config.BUS_REDIS_URL ?? config.REDIS_URL, "main:bus-pub") : null;
  const busSub = hasRedis ? createRedisClient(config.BUS_REDIS_URL ?? config.REDIS_URL, "main:bus-sub") : null;
  // blocking reads of the api command stream need their own connection
  const commandReader = hasRedis ? createRedisClient(config.REDIS_URL, "main:command-reader") : null;

  const catalogUtils = deps.catalogUtils ?? (config.releaseClient ? new ReleaseCatalog(config.releaseClient) : new CatalogUtils(config.catalog ?? loadCatalog()));
  const roomStore = deps.roomStore ?? new RedisRoomManager(redis);
  const defaultWorkerId = config.workerId ?? config.WORKER_ID ?? process.env.WORKER_ID ?? "worker-0";
  let workerHealth = null;
  const handleWorker = deps.handleWorker ?? {
    assignWorker() {
      const live = workerHealth
        ? Object.entries(workerHealth.getWorkers())
            .filter(([, w]) => w.status === "up")
            .sort((a, b) => (a[1].rooms ?? 0) - (b[1].rooms ?? 0))
        : [];
      return live.length ? live[0][0] : defaultWorkerId;
    },
  };
  const roomManager = new RoomManager(
    null,
    null,
    null,
    catalogUtils,
    handleWorker,
    new RoomdbHandler(),
    roomStore,
    { machineId: config.MACHINE_ID, wsUrl: config.PUBLIC_WS_URL },
  );

  // websocket / webrtc switch: packages/config/transport.json
  const transport = createRealtimeTransport({
    configFile: config.transportConfigFile,
    watch: config.watchTransportConfig ?? true,
  });

  // multiplayer sessions + match results -> analytics-worker, anomaly-worker
  let eventEmitter;
  if (deps.publisher) {
    eventEmitter = typeof deps.publisher.emitSessionEvent === "function"
      ? deps.publisher
      : new GameEventEmitter(deps.publisher);
  } else {
    eventEmitter = new GameEventEmitter(new StreamPublisher(redis));
  }
  const matchEvents = new MatchEventReporter(eventEmitter);

  const connectionRegistry = new ConnectionRegistry();
  const dispatcher = new MessageDispatcher(connectionRegistry, transport.fastPath);

  const bus = deps.bus ?? new BusClient({
    pub: busPub,
    sub: busSub,
    inChannel: channels.mainIn(config.MACHINE_ID),
    source: "main",
  });
  const workerRouter = new WorkerRouter(bus, config.MACHINE_ID);
  const reconnectTokenRepo = deps.reconnectTokens ?? new RedisRecconectToken(redis);
  const reconnectionManager = new ReconnectionManager({
    roomManager,
    connectionRegistry,
    dispatcher,
    workerRouter,
    tokenRepo: reconnectTokenRepo,
    timings: config.timings,
  });
  const resultReceiver = new WorkerResultReceiver(bus, dispatcher, roomManager, reconnectionManager, matchEvents);
  const matchService = new MatchService(roomManager, workerRouter, dispatcher, resultReceiver, matchEvents);
  workerHealth = new WorkerHealthMonitor({
    bus,
    roomManager,
    dispatcher,
    workerRouter,
    resultReceiver,
    reconnectionManager,
    timings: config.workerTimings,
    matchEvents,
  });
  const messageHandler = new HandleMessage(
    roomManager,
    workerRouter,
    matchService,
    reconnectionManager,
    workerHealth,
    transport.commands(),
  );
  transport.setMessageHandler(messageHandler);
  const connectionManager = new ConnectionManager(
    connectionRegistry,
    reconnectionManager,
    roomManager,
    messageHandler,
    { onSocketClosed: transport.onSocketClosed },
  );
  const heartbeat = new HeartbeatManager({
    connectionRegistry,
    roomManager,
    reconnectionManager,
    intervalMs: config.timings?.HEARTBEAT_INTERVAL_MS,
  });

  const roomCommandHandler = new RoomCommandHandler({
    roomManager,
    dispatcher,
    connectionManager,
    reconnectionManager,
  });

  const commandExecutor = {
    execute: (cmd) => executeCommand(roomCommandHandler, cmd, { machineId: config.MACHINE_ID }),
  };

  const commandConsumer = hasRedis && commandReader
    ? new StreamCommandConsumer({
        redis,
        reader: commandReader,
        machineId: config.MACHINE_ID,
        commandHandler: roomCommandHandler,
      })
    : null;

  const wsAuthSecret = config.wsAuthSecret ?? config.WS_AUTH_SECRET ?? null;
  const wsTokenVerifier = deps.wsTickets ?? (hasRedis ? new RedisWsTokenVerifierRepo(redis) : null);

  async function start() {
    resultReceiver.register();
    workerHealth.register();
    await bus.start();
    if (commandConsumer) await commandConsumer.start();
    heartbeat.start();
    workerHealth.start();
  }

  async function stop() {
    heartbeat.stop();
    workerHealth.stop();
    try {
      await transport.shutdown();
      if (commandConsumer) await commandConsumer.stop();
      await bus.stop();
    } finally {
      if (redis) redis.disconnect();
      if (busPub) busPub.disconnect();
      if (busSub) busSub.disconnect();
    }
  }

  return {
    start,
    stop,
    redis,
    busPub,
    busSub,
    bus,
    commandConsumer,
    heartbeat,
    workerHealth,
    transport,
    reconnectionManager,
    reconnectTokenRepo,
    roomManager,
    roomStore,
    connectionManager,
    connectionRegistry,
    wsTokenVerifier,
    roomCommandHandler,
    commandExecutor,
    wsAuthSecret,
  };
}
