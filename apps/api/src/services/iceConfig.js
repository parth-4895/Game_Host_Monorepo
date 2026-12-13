// apps/api/src/services/iceConfig.js
// STUN/TURN servers for the WebRTC DataChannel (docs/WEBRTC_TRANSPORT.md), with short-lived
// TURN credentials: the coturn REST scheme (use-auth-secret) -> username "<expiry>:<user>",
// credential = base64(HMAC-SHA1(TURN_SECRET, username)). A fixed TURN_USERNAME / TURN_PASSWORD
// works too. Same settings and output as the dev host page's /host/ice (vite.host.config.js).
import crypto from "crypto";

const list = (v) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/**
 * @param {string} userId
 * @param {{ STUN_URLS?, TURN_URLS?, TURN_SECRET?, TURN_USERNAME?, TURN_PASSWORD?, TURN_TTL_SEC?, FORCE_TURN? }} cfg
 * @param {number} [nowMs]
 * → { iceServers, iceTransportPolicy }
 */
export function iceConfigFor(userId, cfg, nowMs = Date.now()) {
  const iceServers = [];
  const stun = list(cfg.STUN_URLS ?? "stun:stun.l.google.com:19302");
  if (stun.length) iceServers.push({ urls: stun });

  const turn = list(cfg.TURN_URLS);
  if (turn.length && cfg.TURN_SECRET) {
    const expiry = Math.floor(nowMs / 1000) + Number(cfg.TURN_TTL_SEC ?? 3600);
    const user = String(userId).replace(/[^\w.@-]/g, "").slice(0, 64) || "player";
    const username = `${expiry}:${user}`;
    const credential = crypto.createHmac("sha1", cfg.TURN_SECRET).update(username).digest("base64");
    iceServers.push({ urls: turn, username, credential });
  } else if (turn.length && cfg.TURN_USERNAME) {
    iceServers.push({ urls: turn, username: cfg.TURN_USERNAME, credential: cfg.TURN_PASSWORD ?? "" });
  }
  return { iceServers, iceTransportPolicy: cfg.FORCE_TURN === "1" ? "relay" : "all" };
}
