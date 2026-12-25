import fs from "node:fs/promises";
import { watch } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AppError, Errors } from "@game-portal/errors";
import { createRedisClient } from "@game-portal/data/dbAcessScripts/redisClient.js";
import { RedisGameStateRepo } from "@game-portal/data/redis/RedisGameStateRepo.js";
import { GameCommandStreams } from "@game-portal/data/redis/gameCommandStreams.js";
import { StreamPublisher } from "@game-portal/data/streams/StreamPublisher.js";
import { MemoryGameStateRepo } from "@game-portal/data/memory/MemoryGameStateRepo.js";
import { BusClient } from "../../../../apps/game-server/src/bus/BusClient.js";
import { createMemoryBus } from "../../../../apps/game-server/src/bus/MemoryBus.js";
import { channels } from "../../../../apps/game-server/src/bus/channels.js";
import { GameLoader } from "../../../../apps/game-server/src/plugins/GameLoader.js";
import { PluginValidator } from "../../../../apps/game-server/src/plugins/PluginValidator.js";
import { AsyncMoveProcessor } from "../../../../apps/game-server/src/async/AsyncMoveProcessor.js";
import { AsyncCommandHandler } from "../../../../apps/game-server/src/async/AsyncCommandHandler.js";
import { StreamCommandConsumer } from "../../../../apps/game-server/src/commands/StreamCommandConsumer.js";
import { createWorker } from "../../../../apps/game-server/src/workers/createWorker.js";
import { buildServer } from "../game/buildServer.js";
import { FAKE_USERS } from "../devApi/fakeUsers.js";
import { ObservableStreamPublisher } from "../stores/ObservableStreamPublisher.js";
import { attachDbAdapterToPublisher, buildDbBackedRepos, loadDbAdapter } from "../stores/dbAdapter.js";
import { createCatalogFromManifest, readManifestInput } from "./manifestCatalog.js";

/**
 * Start an independent Game Worker layer (`GameWorker` + `RoomRuntime` + `AsyncCommandHandler`).
 * Can run in-process with `MemoryBus` or across machines via Redis Pub/Sub + Streams (`--store redis`).
 */
export async function startWorkerLayer({
  gameDir = ".",
  store = "memory",
  redisUrl = null,
  busRedisUrl = null,
  machineId = "devkit",
  workerId = "worker-0",
  bus = null,
  gameStateRepo = null,
  publisher = null,
  dbAdapter = null,
  commandStream = null,
  conformance = true,
  watchFiles = false,
  onReload = null,
  onBuildError = null,
} = {}) {
  process.env.CONFIG_ENV_FILE ??= "none";
  if (!["memory", "redis"].includes(store)) {
    throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, { field: "store", value: store });
  }
  if (store === "redis" && !redisUrl) {
    throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, { field: "redisUrl", reason: "store=redis requires --redis-url" });
  }

  const source = await fs.realpath(gameDir);
  const initial = (await readManifestInput(source)).manifest;
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "console-game-worker-"));

  const removeDir = async (dir) => {
    const rel = path.relative(tempRoot, path.resolve(dir));
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return;
    await fs.rm(dir, { recursive: true, force: true });
  };

  async function prepare() {
    const { manifest } = await readManifestInput(source);
    const buildDir = await fs.mkdtemp(path.join(tempRoot, "build-"));
    try {
      if (manifest.executionModel !== "singleplayer") {
        await buildServer({ gameDir: source, outDir: path.join(buildDir, "server") });
      }
      const catalogUtils = createCatalogFromManifest(manifest, "server/index.js");
      if (manifest.executionModel !== "singleplayer") {
        const loader = new GameLoader(catalogUtils, buildDir, new PluginValidator(), {
          contextOptions: { conformance, timeoutMs: 200 },
        });
        const loaded = await loader.get(manifest.gameId);
        try {
          const ids = FAKE_USERS.slice(0, manifest.playerConfig.minPlayers).map((u) => u.id);
          const state = loaded.plugin.getInitialState(ids, {});
          for (const id of ids) loaded.plugin.getPlayerView(state, id);
          loaded.plugin.checkWinCondition(state);
        } finally {
          loaded.dispose();
        }
      }
      return { buildDir, manifest, catalogUtils };
    } catch (err) {
      await removeDir(buildDir);
      throw err;
    }
  }

  const loadedAdapter = typeof dbAdapter === "string" ? await loadDbAdapter(dbAdapter) : dbAdapter ?? null;
  const dbRepos = loadedAdapter ? buildDbBackedRepos(loadedAdapter) : {};

  let redisConns = null;
  let sharedBus = bus;
  let defaultBusPair = null;
  let sharedStateRepo = gameStateRepo ?? dbRepos.gameStateRepo ?? null;
  let sharedPublisher = publisher;
  let detachAdapter = () => {};

  if (store === "redis") {
    const busUrl = busRedisUrl ?? redisUrl;
    const pub = createRedisClient(busUrl, `${workerId}:pub`);
    const sub = createRedisClient(busUrl, `${workerId}:sub`);
    const data = createRedisClient(redisUrl, `${workerId}:data`);
    const asyncReader = createRedisClient(redisUrl, `${workerId}:async-reader`);
    redisConns = { pub, sub, data, asyncReader };
    sharedBus = new BusClient({
      pub,
      sub,
      inChannel: channels.workerIn(machineId, workerId),
      source: workerId,
    });
    sharedStateRepo ??= new RedisGameStateRepo(data);
    sharedPublisher ??= new StreamPublisher(data, { maxLen: 10_000 });
  } else {
    if (!sharedBus) {
      defaultBusPair = createMemoryBus({ machineId, workerId });
      sharedBus = defaultBusPair.worker;
    }
    sharedStateRepo ??= new MemoryGameStateRepo();
    sharedPublisher ??= new ObservableStreamPublisher();
    if (!publisher && loadedAdapter?.onEvent) {
      detachAdapter = attachDbAdapterToPublisher(sharedPublisher, loadedAdapter);
    }
  }

  async function activate(candidate) {
    const { buildDir, manifest, catalogUtils } = candidate;
    const loader = new GameLoader(catalogUtils, buildDir, new PluginValidator(), {
      contextOptions: { conformance, timeoutMs: 200 },
    });
    const asyncHandler = new AsyncCommandHandler({ processor: new AsyncMoveProcessor({ gameLoader: loader }) });

    let asyncCommands = null;
    let unregisterAsync = null;

    if (store === "redis") {
      asyncCommands = new StreamCommandConsumer({
        redis: redisConns.data,
        reader: redisConns.asyncReader,
        machineId,
        consumerName: `${machineId}:${workerId}`,
        streams: [GameCommandStreams.async],
        group: GameCommandStreams.asyncConsumerGroup,
        claimStream: GameCommandStreams.async,
        commandHandler: asyncHandler,
      });
    } else if (commandStream) {
      unregisterAsync = commandStream.registerAsyncHandler(asyncHandler);
    }

    const instance = createWorker({
      machineId,
      workerId,
      bus: sharedBus,
      gameStateRepo: sharedStateRepo,
      publisher: sharedPublisher,
      catalogUtils,
      gamesDir: buildDir,
      asyncCommands,
      contextOptions: { conformance, timeoutMs: 200 },
    });

    await instance.start();

    return {
      ...candidate,
      instance,
      asyncHandler,
      stop: async () => {
        unregisterAsync?.();
        await instance.stop();
      },
    };
  }

  let current = await activate(await prepare());
  let watcher = null;
  let timer = null;
  let stopping = false;
  let reloadPromise = null;
  let reloadQueued = false;

  async function reload() {
    if (stopping) return false;
    let candidate;
    try {
      candidate = await prepare();
    } catch (err) {
      onBuildError?.(err);
      return false;
    }
    const previous = current;
    try {
      await previous.stop();
      current = await activate(candidate);
      await removeDir(previous.buildDir);
      onReload?.(current.manifest);
      return true;
    } catch (err) {
      await removeDir(candidate.buildDir);
      current = await activate(previous);
      onBuildError?.(err);
      return false;
    }
  }

  function requestReload() {
    if (stopping) return Promise.resolve(false);
    if (reloadPromise) {
      reloadQueued = true;
      return reloadPromise;
    }
    reloadPromise = (async () => {
      let result;
      do {
        reloadQueued = false;
        result = await reload();
      } while (reloadQueued && !stopping);
      return result;
    })().finally(() => {
      reloadPromise = null;
    });
    return reloadPromise;
  }

  if (watchFiles) {
    watcher = watch(source, { recursive: true }, (_evt, file) => {
      const name = String(file ?? "").replaceAll("\\", "/");
      if (name === "manifest.json" || name.startsWith("server/")) {
        clearTimeout(timer);
        timer = setTimeout(() => {
          requestReload().catch((err) => onBuildError?.(err));
        }, 200);
      }
    });
  }

  return {
    role: "worker",
    store,
    machineId,
    workerId,
    gameId: initial.gameId,
    mainBus: defaultBusPair?.main ?? null,
    publisher: sharedPublisher ?? null,
    gameStateRepo: sharedStateRepo,
    get manifest() {
      return current.manifest;
    },
    get worker() {
      return current.instance.worker;
    },
    reload: requestReload,
    async stop() {
      stopping = true;
      clearTimeout(timer);
      watcher?.close();
      detachAdapter();
      if (reloadPromise) await reloadPromise.catch(() => {});
      await current?.stop();
      if (redisConns) {
        redisConns.pub.disconnect();
        redisConns.sub.disconnect();
        redisConns.data.disconnect();
        redisConns.asyncReader.disconnect();
      }
      await fs.rm(tempRoot, { recursive: true, force: true });
    },
  };
}
