// worker health / crash recovery settings of the main process
export const WORKER_TIMINGS = {
  CHECK_INTERVAL_MS: 1000,
  DOWN_AFTER_MS: 3000, // 3 missed heartbeats (1s each) -> worker marked down
  RECOVERY_TIMEOUT_MS: 30000, // worker not back by then -> its matches end with server_error
  MAX_ROOM_RESTORES: 2, // a room restored more often probably crashes the worker itself
};
