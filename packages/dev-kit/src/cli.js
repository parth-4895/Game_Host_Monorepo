#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { buildGame } from "./game/buildGame.js";
import { initGame } from "./game/initGame.js";
import { validateArtifact } from "./game/validateArtifact.js";
import { archiveArtifact } from "./game/archive.js";
import { verifyGithubSubmission } from "./game/verifyGithubSubmission.js";

const USAGE = `Usage:
  console-game init [dir] [--name "My Game"] [--template dual|ws|iframe] [--with-api] [--force]
  console-game dev [gameDir] [--port 4300|auto] [--auto-port] [--panes] [--players 2] [--client-url URL] [--topology single|split] [--store memory|redis] [--delay 0] [--db-adapter file.js]
  console-game start <all|server|api|game-server|worker|dashboard> [gameDir] [options]
  console-game bundle <gameDir> --out <newDirectory> [--tag v1.0.0] [--registration file.json] [--runtime]
  console-game validate <artifactDir> [--tag v1.0.0] [--registration file.json] [--runtime]
  console-game simulate <artifactDir> [--games 3] [--moves 100] [--seed 1] [--players N] [--scenario actions.json]
  console-game verify-submission <submission.json> --registration <file.json> --archive <bundle.zip> --actor-id <id>`;

function parsePortOption(raw, fallback) {
  if (raw === undefined) return fallback;
  if (raw === "auto") return "auto";
  const num = Number(raw);
  return Number.isNaN(num) ? raw : num;
}

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h", default: false },
      name: { type: "string" },
      template: { type: "string" },
      "with-api": { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      out: { type: "string" },
      tag: { type: "string" },
      registration: { type: "string" },
      archive: { type: "string" },
      "actor-id": { type: "string" },
      port: { type: "string" },
      "auto-port": { type: "boolean", default: false },
      "ws-port": { type: "string" },
      "api-port": { type: "string" },
      bind: { type: "string" },
      lan: { type: "boolean", default: false },
      "public-ws-url": { type: "string" },
      "machine-id": { type: "string" },
      "worker-id": { type: "string" },
      store: { type: "string" },
      topology: { type: "string" },
      "redis-url": { type: "string" },
      "bus-redis-url": { type: "string" },
      "ws-auth-secret": { type: "string" },
      "bridge-url": { type: "string" },
      "bridge-token": { type: "string" },
      "no-bridge": { type: "boolean", default: false },
      "db-adapter": { type: "string" },
      delay: { type: "string" },
      manifest: { type: "string" },
      "api-url": { type: "string" },
      "ws-url": { type: "string" },
      players: { type: "string" },
      "client-url": { type: "string" },
      panes: { type: "boolean", default: false },
      "no-watch": { type: "boolean", default: false },
      verbose: { type: "boolean", default: false },
      games: { type: "string" },
      moves: { type: "string" },
      seed: { type: "string" },
      scenario: { type: "string" },
      runtime: { type: "boolean", default: false },
    },
  });

  const [command, arg1, arg2] = positionals;
  const delayMs = values.delay === undefined ? 0 : Number(values.delay);
  const watchFiles = !values["no-watch"];

  if (values.help || !command) {
    console.log(USAGE);
    process.exitCode = values.help ? 0 : 1;
  } else if (command === "init") {
    if (positionals.length > 2) throw new Error("Usage: console-game init [dir] [--name \"My Game\"] [--template dual|ws|iframe] [--with-api]");
    const created = await initGame({
      dir: arg1 ?? ".",
      name: values.name,
      template: values.template ?? "dual",
      withApi: values["with-api"],
      force: values.force,
    });
    console.log(JSON.stringify(created, null, 2));
  } else if (command === "dev") {
    if (positionals.length > 2) {
      throw new Error("Usage: console-game dev [gameDir] [--port 4300|auto] [--auto-port] [--panes] [--players 2] [--topology single|split] [--store memory|redis] [--delay 0] [--db-adapter file.js]");
    }
    const input = arg1 ?? ".";
    const { startDevKit } = await import("./startDevKit.js");
    const kit = await startDevKit({
      gameDir: input,
      mode: values.panes ? "panes" : "dashboard",
      port: parsePortOption(values.port, 4300),
      autoPort: values["auto-port"],
      players: values.players === undefined ? undefined : Number(values.players),
      clientUrl: values["client-url"],
      bind: values.bind,
      lan: values.lan,
      store: values.store ?? "memory",
      topology: values.topology ?? "single",
      redisUrl: values["redis-url"] ?? process.env.REDIS_URL,
      busRedisUrl: values["bus-redis-url"] ?? process.env.BUS_REDIS_URL,
      wsAuthSecret: values["ws-auth-secret"] ?? process.env.WS_AUTH_SECRET,
      dbAdapter: values["db-adapter"],
      delayMs,
      watchFiles,
      verbose: values.verbose,
    });
    console.log(`Developer kit (${values.panes ? "panes" : "dashboard"}): ${kit.url}`);
    if (kit.wsUrl) console.log(`WebSocket server: ${kit.wsUrl}`);
    if (kit.clientUrl) console.log(`Client URL: ${kit.clientUrl}`);
    console.log("Server changes rebuild automatically. Ctrl+C stops all servers.");
    let closing = false;
    const shutdown = async () => {
      if (closing) return;
      closing = true;
      try {
        await kit.stop();
      } catch (err) {
        console.error(err);
        process.exitCode = 1;
      }
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  } else if (command === "start") {
    const role = arg1;
    const gameDir = arg2 ?? ".";
    if (!role || positionals.length > 3) {
      throw new Error("Usage: console-game start <all|server|api|game-server|worker|dashboard> [gameDir] [options]");
    }
    const { startLayer } = await import("./layers/startLayer.js");
    const defaultPort = role === "game-server" || role === "server" ? 4310 : 4300;
    const started = await startLayer(role, {
      gameDir,
      manifestPath: values.manifest,
      port: parsePortOption(values.port, defaultPort),
      autoPort: values["auto-port"],
      wsPort: parsePortOption(values["ws-port"], undefined),
      apiPort: parsePortOption(values["api-port"], undefined),
      bind: values.bind,
      lan: values.lan,
      publicWsUrl: values["public-ws-url"],
      machineId: values["machine-id"] ?? process.env.MACHINE_ID,
      workerId: values["worker-id"] ?? process.env.WORKER_ID,
      store: values.store ?? "memory",
      topology: values.topology ?? "single",
      redisUrl: values["redis-url"] ?? process.env.REDIS_URL,
      busRedisUrl: values["bus-redis-url"] ?? process.env.BUS_REDIS_URL,
      wsAuthSecret: values["ws-auth-secret"] ?? process.env.WS_AUTH_SECRET,
      bridgeUrl: values["bridge-url"],
      bridgeToken: values["bridge-token"] ?? process.env.BRIDGE_TOKEN,
      ...(values["no-bridge"] ? { enableBridge: false } : {}),
      dbAdapter: values["db-adapter"],
      delayMs,
      apiUrl: values["api-url"],
      wsUrl: values["ws-url"],
      clientUrl: values["client-url"],
      watchFiles,
    });
    console.log(JSON.stringify({
      role: started.role,
      store: started.store,
      topology: started.topology,
      url: started.url ?? started.apiUrl ?? null,
      wsUrl: started.wsUrl ?? null,
      bridgeUrl: started.bridgeUrl ?? null,
      machineId: started.machineId ?? null,
      workerId: started.workerId ?? null,
    }, null, 2));
    let closing = false;
    const shutdown = async () => {
      if (closing) return;
      closing = true;
      await started.stop().catch((err) => {
        console.error(err);
        process.exitCode = 1;
      });
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  } else if (command === "simulate") {
    if (positionals.length > 2) {
      throw new Error("Usage: console-game simulate <artifactDir> [--games 3] [--moves 100] [--seed 1] [--players N] [--scenario actions.json]");
    }
    const { simulateGame } = await import("./game/simulateGame.js");
    const report = await simulateGame({
      directory: path.resolve(arg1 ?? "."),
      games: values.games === undefined ? 3 : Number(values.games),
      maxMoves: values.moves === undefined ? 100 : Number(values.moves),
      seed: values.seed === undefined ? 1 : Number(values.seed),
      players: values.players === undefined ? undefined : Number(values.players),
      scenario: values.scenario ? JSON.parse(await fs.readFile(values.scenario, "utf8")) : null,
    });
    console.log(JSON.stringify(report, null, 2));
  } else if (command === "verify-submission") {
    if (!values.registration || !values.archive || !values["actor-id"]) {
      throw new Error("verify-submission requires --registration, --archive and --actor-id");
    }
    const report = await verifyGithubSubmission({
      submission: JSON.parse(await fs.readFile(arg1 ?? ".", "utf8")),
      registration: JSON.parse(await fs.readFile(values.registration, "utf8")),
      actorId: values["actor-id"],
      archive: values.archive,
    });
    console.log(JSON.stringify(report, null, 2));
  } else {
    if (!["bundle", "validate"].includes(command) || positionals.length > 2) {
      throw new Error(USAGE);
    }
    const registration = values.registration ? JSON.parse(await fs.readFile(values.registration, "utf8")) : undefined;
    let directory = path.resolve(arg1 ?? ".");
    if (command === "bundle") {
      if (!values.out) throw new Error("bundle requires --out <newDirectory>");
      const built = await buildGame({ gameDir: directory, outDir: values.out, registration, tag: values.tag });
      directory = built.outDir;
    }
    const report = await validateArtifact({ directory, registration, tag: values.tag });
    if (values.runtime) {
      const { simulateGame } = await import("./game/simulateGame.js");
      report.runtime = await simulateGame({ directory, games: 1, validationOnly: true });
    }
    const archive = command === "bundle" ? await archiveArtifact(directory, report.files, `${directory}.zip`) : null;
    console.log(JSON.stringify({ ...report, archive }, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
