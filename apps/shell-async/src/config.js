// Backend location, from Vite env (.env / .env.local):
//   VITE_API_URL   apps/api (default http://localhost:3000)
export const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3000";

// How often the open match is re-fetched to notice an opponent's move.
export const POLL_INTERVAL_MS = Number(import.meta.env.VITE_ASYNC_POLL_MS ?? 10000);
