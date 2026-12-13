// pm2 process file for one game-server machine
// fork mode only: rooms are stateful, so cluster mode round robin would break them
// usage: GAME_WORKERS=1 pm2 start ecosystem.config.cjs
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
    GAMES_DIR: process.env.GAMES_DIR,
  },
}));

const main = {
  name: "game-server-main",
  script: "src/index.js",
  cwd: __dirname,
  exec_mode: "fork", // owns the ws port, exactly one per machine
  instances: 1,
  autorestart: true,
  kill_timeout: 5000,
  env: {
    MACHINE_ID,
    GAME_SERVER_PORT: process.env.GAME_SERVER_PORT ?? 3001,
    GAMES_DIR: process.env.GAMES_DIR,
  },
};

module.exports = {
  apps: [main, ...workers],
};
