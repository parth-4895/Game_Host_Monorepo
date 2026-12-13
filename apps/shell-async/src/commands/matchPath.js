export const matchPath = (matchId, suffix = "") =>
  `/api/async-games/${encodeURIComponent(matchId)}${suffix}`;
