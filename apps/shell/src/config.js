// Backend location, from Vite env (.env / .env.local):
//   VITE_API_URL          apps/api          (default http://localhost:3000)
// The game-server's address comes with each ws ticket the api hands out.
export const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3000";
