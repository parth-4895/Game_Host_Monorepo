// the protocol switch: packages/config/transport.json (or the file in TRANSPORT_CONFIG)
//
//   mode: "websocket"  everything over the websocket (the default, nothing webrtc is loaded)
//         "webrtc"     websocket for control + a WebRTC DataChannel for fast game data
//
// TRANSPORT_MODE env overrides mode. The file is watched: a change applies to new
// connections (new RTC_OFFERs) within ~1s, channels that are already open keep running.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { getLogger } from "@game-portal/observability";

const log = getLogger("transport");
const __dirName = path.dirname(fileURLToPath(import.meta.url));

export const TRANSPORT_CONFIG_FILE =
  process.env.TRANSPORT_CONFIG ?? path.resolve(__dirName, "../../../../packages/config/transport.json");

export const MODES = ["websocket", "webrtc"];

const WEBRTC_DEFAULTS = {
  fastMessages: ["MATCH_STATE_UPDATE"],
  inboundMessages: ["SEND_ACTION"],
  iceServers: ["stun:stun.l.google.com:19302"],
  portRangeBegin: 50000,
  portRangeEnd: 50100,
  connectTimeoutMs: 5000,
  maxFastMessageBytes: 8192,
  maxBufferedBytes: 65536,
  reliableTailMs: 250,
};

export class TransportConfig {
  #config;
  #watching = false;

  constructor(file = TRANSPORT_CONFIG_FILE) {
    this.file = file;
    this.#config = this.#read();
  }

  getMode() {
    return this.#config.mode;
  }

  getWebrtc() {
    return this.#config.webrtc;
  }

  watch() {
    if (this.#watching) return;
    this.#watching = true;
    const watcher = fs.watchFile(this.file, { interval: 1000 }, () => {
      const before = this.#config.mode;
      this.#config = this.#read();
      log.info({ mode: this.#config.mode, previous: before, file: this.file }, "transport config reloaded");
    });
    watcher.unref?.();
  }

  stop() {
    if (this.#watching) fs.unwatchFile(this.file);
    this.#watching = false;
  }

  #read() {
    let file = {};
    try {
      file = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch (err) {
      if (err.code !== "ENOENT") log.warn({ file: this.file, reason: err.message }, "cannot read transport config, using defaults");
    }
    let mode = process.env.TRANSPORT_MODE ?? file.mode ?? "websocket";
    if (!MODES.includes(mode)) {
      log.warn({ mode, allowed: MODES }, "unknown transport mode, using websocket");
      mode = "websocket";
    }
    const webrtc = { ...WEBRTC_DEFAULTS, ...(file.webrtc ?? {}) };
    delete webrtc._help;
    return { mode, webrtc };
  }
}
