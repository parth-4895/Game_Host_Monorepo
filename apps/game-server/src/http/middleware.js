// HTTP middleware for the game-server's REST side (the shells call it
// directly from the browser). Same auth and CORS rules as apps/api.

/** Bearer header first, then the dev-login cookie. */
function readAccessToken(req) {
  const [scheme, value] = (req.headers.authorization ?? '').split(' ');
  if (scheme?.toLowerCase() === 'bearer' && value) return value;
  const cookie = req.headers.cookie ?? '';
  const match = /(?:^|;\s*)access_token=([^;]+)/.exec(cookie);
  return match ? decodeURIComponent(match[1]) : null;
}

export function authMiddleware(authAdapter) {
  return async (req, res, next) => {
    const token = readAccessToken(req);
    const user = token ? await authAdapter.verifyToken(token) : null;
    if (!user) return res.status(401).json({ error: 'unauthorized' });
    req.user = { userId: user.userId };
    next();
  };
}

export function corsMiddleware(allowedOrigins) {
  const allowed = new Set(allowedOrigins);
  return (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && allowed.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
        res.setHeader('Access-Control-Max-Age', '600');
        return res.status(204).end();
      }
    }
    next();
  };
}
