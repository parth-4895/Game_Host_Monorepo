// pm2 process file for one game-server machine
// fork mode only: rooms are stateful, so cluster mode round robin would break them
// usage: GAME_WORKERS=1 pm2 start ecosystem.config.cjs
// the main process (ws server) is added here once src/index.js is wired
const MACHINE_ID = process.env.MACHINE_ID ?? "local";
const GAME_WORKERS = Number(process.env.GAME_WORKERS ?? 1);

const workers = Array.from({ length: GAME_WORKERS }, (_, i) => ({
  name: `game-worker-${i}`,
  script: "src/workers/workerMain.js",
  cwd: __dirname,
  exec_mode: "fork",
  instances: 1,
  autorestart: true,
  kill_timeout: 5000,
  env: {
    WORKER_ID: `worker-${i}`,
    MACHINE_ID,
  },
}));

module.exports = {
  apps: [...workers],
};
