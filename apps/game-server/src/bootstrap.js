// dependency wiring of the game-server main process
// the game-server owns no database: only redis (shared) and the machine local bus redis
import { createRedisClient } from "@game-portal/data/dbAcessScripts/redisClient.js";
import { RedisRoomManager } from "@game-portal/data/redis/RedisRoomManager.js";
import { RedisRecconectToken } from "@game-portal/data/redis/RedisRecconectToken.js";
import { ReddisWsTokenVerifierRepo } from "@game-portal/data/redis/RedisWsTokenVerifierRepo.js";
import { BusClient } from "./bus/BusClient.js";
import { channels } from "./bus/channels.js";
import { CatalogUtils, loadCatalog } from "./gameCatalogScripts/catalogUtils.js";
import { MatchService } from "./rooms/MatchService.js";
import { RoomdbHandler } from "./rooms/RoomdbHandler.js";
import { RoomManager } from "./rooms/RoomManager.js";
import { ConnectionManager } from "./session/connectionManager.js";
import { ConnectionRegistry } from "./session/ConnectionRegistry.js";
import { MessageDispatcher } from "./socket/MessageDispatcher.js";
import { HandleMessage } from "./socket/messageHandlers/HandleMessage.js";
import { WorkerResultReceiver } from "./workers/WorkerResultReceiver.js";
import { WorkerRouter } from "./workers/WorkerRouter.js";

// config: { REDIS_URL, BUS_REDIS_URL, MACHINE_ID, catalog? }
export async function bootstrap(config) {
  const redis = createRedisClient(config.REDIS_URL, "main:data");
  const busPub = createRedisClient(config.BUS_REDIS_URL, "main:bus-pub");
  const busSub = createRedisClient(config.BUS_REDIS_URL, "main:bus-sub");

  const catalogUtils = new CatalogUtils(config.catalog ?? loadCatalog());
  const roomManager = new RoomManager(
    null,
    null,
    null,
    catalogUtils,
    null,
    new RoomdbHandler(),
    new RedisRoomManager(redis),
  );

  const connectionRegistry = new ConnectionRegistry();
  const dispatcher = new MessageDispatcher(connectionRegistry);

  const bus = new BusClient({
    pub: busPub,
    sub: busSub,
    inChannel: channels.mainIn(config.MACHINE_ID),
    source: "main",
  });
  const workerRouter = new WorkerRouter(bus, config.MACHINE_ID);
  const resultReceiver = new WorkerResultReceiver(bus, dispatcher, roomManager);
  const matchService = new MatchService(roomManager, workerRouter, dispatcher, resultReceiver);
  const messageHandler = new HandleMessage(roomManager, workerRouter, matchService);
  const connectionManager = new ConnectionManager(
    connectionRegistry,
    new RedisRecconectToken(redis),
    roomManager,
    messageHandler,
  );

  resultReceiver.register();
  await bus.start();

  return {
    redis,
    busPub,
    busSub,
    bus,
    roomManager,
    connectionManager,
    connectionRegistry,
    wsTokenVerifier: new ReddisWsTokenVerifierRepo(redis),
  };
}
