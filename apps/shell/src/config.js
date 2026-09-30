// Backend locations, from Vite env (.env / .env.local):
//   VITE_API_URL          apps/api          (default http://localhost:3000)
//   VITE_GAME_SERVER_URL  apps/game-server  (default http://localhost:3001)
export const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3000";
export const GAME_SERVER_URL = import.meta.env.VITE_GAME_SERVER_URL ?? "http://localhost:3001";
