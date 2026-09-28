// timings of the connection state machine (files/newInfra.txt)
export const TIMINGS = {
  HEARTBEAT_INTERVAL_MS: 5000, // every socket is pinged, no pong by the next round = missed
  PROBE_INTERVAL_MS: 1500, // soft ghost: probe ping every 1-2s while the socket is still open
  SOFT_GHOST_MS: 9000, // soft ghost window (8-10s), the game is not told anything
  HARD_GHOST_MS: 30000, // afk window after the socket is gone, then the seat is marked left
  REASSUMPTION_TOKEN_TTL_SEC: 5 * 60 * 60,
};
