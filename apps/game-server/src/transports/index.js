// realtime transport of the game-server: websocket only, or websocket + WebRTC DataChannel
// switch: packages/config/transport.json `mode` (or TRANSPORT_MODE)
//
// the webrtc part is always wired but completely passive in websocket mode:
// RTC_OFFERs are refused with E8001 and nothing native is loaded, so switching the file
// to "webrtc" at runtime enables it for new connections without a restart
import { getLogger } from "@game-portal/observability";
import { TransportConfig } from "./transportConfig.js";
import { FastPath } from "./webrtc/FastPath.js";
import { RtcManager } from "./webrtc/RtcManager.js";

const log = getLogger("transport");

// -> { config, rtc, fastPath, commands(), setMessageHandler(), onSocketClosed(ws), getStats(), shutdown() }
export function createRealtimeTransport({ configFile, watch = true } = {}) {
  const config = new TransportConfig(configFile);
  if (watch) config.watch();
  const stats = { offers: 0, opened: 0, fallbacks: 0, fastOut: 0, fastIn: 0, fallbackOut: 0, tailOut: 0 };
  const rtc = new RtcManager({ transportConfig: config, stats });
  const fastPath = new FastPath({ transportConfig: config, stats });
  log.info({ mode: config.getMode(), file: config.file }, "realtime transport");

  return {
    config,
    rtc,
    fastPath,
    commands: () => rtc.commands(),
    setMessageHandler: (handler) => rtc.setMessageHandler(handler),
    onSocketClosed: (ws) => rtc.close(ws, "socket closed"),
    getStats: () => rtc.getStats(),
    shutdown: async () => {
      config.stop();
      await rtc.shutdown();
    },
  };
}
