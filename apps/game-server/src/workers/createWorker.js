import { CatalogUtils, GAMES_DIR, loadCatalog } from "../gameCatalogScripts/catalogUtils.js";
import { GameLoader } from "../plugins/GameLoader.js";
import { ReleaseCatalog } from "../gameCatalogScripts/ReleaseCatalog.js";
import { PluginValidator } from "../plugins/PluginValidator.js";
import { GameWorker } from "./GameWorker.js";
import { channels } from "../bus/channels.js";
import { Streams } from "@game-portal/data/streams/StreamNames.js";
import { AppError, Errors } from "@game-portal/errors";
import { SandboxContextBudget } from "../plugins/SandboxContextBudget.js";

export function createWorker({
  machineId = process.env.MACHINE_ID ?? "local",
  workerId = process.env.WORKER_ID ?? "worker-0",
  bus,
  gameStateRepo = null,
  publisher = null,
  catalogUtils = null,
  gamesDir = null,
  asyncCommands = null,
  releaseClient = null,
  pluginCache = null,
  contextOptions = {},
  isolatedPluginsEnabled = false,
  sandboxContextBudget = new SandboxContextBudget(),
} = {}) {
  if (!bus) {
    throw new AppError(Errors.BUS_CONFIG_MISSING, { workerId, machineId });
  }

  const catalog = catalogUtils ?? (releaseClient ? new ReleaseCatalog(releaseClient) : new CatalogUtils(loadCatalog()));
  const resolvedGamesDir = gamesDir ?? GAMES_DIR;
  const gameLoader = new GameLoader(catalog, resolvedGamesDir, new PluginValidator(), {
    releaseClient, pluginCache, contextOptions, isolatedPluginsEnabled, sandboxContextBudget,
  });

  const onMatchFinished = publisher
    ? (event) =>
        typeof publisher.publish === "function"
          ? publisher.publish(Streams.GAME_FINISHED, event)
          : publisher(event)
    : null;

  const worker = new GameWorker({
    bus,
    workerId,
    mainChannel: channels.mainIn(machineId),
    gameLoader,
    snapshotRepo: gameStateRepo,
    onMatchFinished,
  });

  return {
    start: async () => {
      await worker.start();
      if (asyncCommands) {
        await asyncCommands.start();
      }
    },
    stop: async () => {
      if (asyncCommands) {
        await asyncCommands.stop();
      }
      await worker.stop();
    },
    worker,
  };
}
