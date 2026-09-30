// structured logging (pino) for every backend process, controlled by one file:
//     packages/config/logging.json   (or the file in LOG_CONFIG)
//
//   level    global level: trace | debug | info | warn | error | fatal | silent
//   modules  per module level, eg. { "bus": "debug", "reconnect": "trace" }
//   pretty   true = readable colored lines, false = one json object per line (for Loki etc.)
//
// the file is watched: saving it changes the levels of the running process within ~1s,
// no restart. LOG_LEVEL / LOG_PRETTY env vars override the file (fixed until restart).
//
// errors: log.fail(err, "what failed", { roomId }) logs the error code + details;
// when the module is at debug (or trace) the error name, catalog description and stack are added
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pino from "pino";
import pretty from "pino-pretty";
import { describeError } from "@game-portal/errors";

const __dirName = path.dirname(fileURLToPath(import.meta.url));
export const LOG_CONFIG_FILE = process.env.LOG_CONFIG ?? path.resolve(__dirName, "../config/logging.json");

const LEVEL_VALUES = pino.levels.values; // trace 10 … fatal 60
const LEVELS = new Set([...Object.keys(LEVEL_VALUES), "silent"]);
const DEFAULTS = { level: "info", pretty: true, modules: {} };

const state = {
  service: process.env.SERVICE_NAME ?? "app",
  config: readConfig(),
  root: null,
  loggers: new Map(), // module -> ModuleLogger
  watching: false,
};
state.root = buildRoot();

function readConfig() {
  let file = {};
  try {
    file = JSON.parse(fs.readFileSync(LOG_CONFIG_FILE, "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") {
      process.stderr.write(`[logger] cannot read ${LOG_CONFIG_FILE}, using defaults: ${err.message}\n`);
    }
  }
  const validLevel = (l) => (LEVELS.has(l) ? l : undefined);
  const modules = {};
  for (const [name, level] of Object.entries(file.modules ?? {})) {
    if (validLevel(level)) modules[name] = level;
  }
  return {
    level: validLevel(process.env.LOG_LEVEL) ?? validLevel(file.level) ?? DEFAULTS.level,
    pretty: process.env.LOG_PRETTY ? process.env.LOG_PRETTY !== "false" : (file.pretty ?? DEFAULTS.pretty),
    modules,
  };
}

function buildRoot() {
  const stream = state.config.pretty
    ? pretty({
        translateTime: "HH:MM:ss.l",
        ignore: "pid,hostname,service,module",
        messageFormat: "{service} [{module}] {msg}",
        singleLine: true,
        sync: true,
      })
    : pino.destination({ dest: 1, sync: true });
  // the root lets everything through, each module logger has its own level
  return pino({ level: "trace", base: { service: state.service }, timestamp: pino.stdTimeFunctions.isoTime }, stream);
}

// AppError: code + details, plus name / description / cause / stack when verbose
function serializeErr(err, verbose) {
  if (!err || typeof err !== "object") return err;
  if (err.name === "AppError") {
    const out = { code: err.code };
    if (err.details && Object.keys(err.details).length) out.details = err.details;
    if (verbose) {
      out.errorName = err.key;
      out.description = describeError(err.code)?.message;
      if (err.cause) out.cause = err.cause.message ?? String(err.cause);
      out.stack = err.stack;
    }
    return out;
  }
  const out = { type: err.name, message: err.message };
  if (verbose) out.stack = err.stack;
  return out;
}

class ModuleLogger {
  constructor(module) {
    this.module = module;
    this.bind();
  }

  // (re)created on init and on every config change
  bind() {
    const level = state.config.modules[this.module] ?? state.config.level;
    const verbose = level !== "silent" && LEVEL_VALUES[level] <= LEVEL_VALUES.debug;
    this.pino = state.root.child(
      { module: this.module },
      { level, serializers: { err: (e) => serializeErr(e, verbose) } },
    );
  }

  trace(...args) { this.pino.trace(...args); }
  debug(...args) { this.pino.debug(...args); }
  info(...args) { this.pino.info(...args); }
  warn(...args) { this.pino.warn(...args); }
  error(...args) { this.pino.error(...args); }
  fatal(...args) { this.pino.fatal(...args); }

  isDebug() {
    return this.pino.isLevelEnabled("debug");
  }

  // log.fail(err, "restore failed", { roomId }, "warn")
  fail(err, msg, context = {}, level = "error") {
    this.pino[level]({ ...context, err }, msg);
  }
}

// call once at process start (entry file) with the process name shown on every line
export function initLogging({ service, watch = true } = {}) {
  if (service) state.service = service;
  rebuild();
  if (watch && !state.watching) {
    state.watching = true;
    const watcher = fs.watchFile(LOG_CONFIG_FILE, { interval: 1000 }, () => {
      state.config = readConfig();
      rebuild();
      getLogger("logging").info(
        { level: state.config.level, modules: state.config.modules, pretty: state.config.pretty },
        "logging config reloaded",
      );
    });
    watcher.unref?.(); // never keeps the process alive
  }
}

// one logger per module name, eg. getLogger("bus")
export function getLogger(module) {
  if (!state.loggers.has(module)) {
    state.loggers.set(module, new ModuleLogger(module));
  }
  return state.loggers.get(module);
}

export function stopLogging() {
  if (state.watching) fs.unwatchFile(LOG_CONFIG_FILE);
  state.watching = false;
}

function rebuild() {
  state.root = buildRoot();
  for (const logger of state.loggers.values()) logger.bind();
}
