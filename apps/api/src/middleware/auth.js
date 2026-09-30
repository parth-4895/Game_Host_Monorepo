// Accepts either an `Authorization: Bearer <supabase access token>` header
// (the shells and any non-browser client) or the `access_token` cookie set
// by the dev login route. The header wins when both are present.
export function readAccessToken(req) {
  const header = req.headers.authorization ?? "";
  const [scheme, value] = header.split(" ");
  if (scheme?.toLowerCase() === "bearer" && value) return value;
  return req.cookies?.access_token ?? null;
}

export function authMiddleware(authAdapter) {
  return async (req, res, next) => {
    const token = readAccessToken(req);
    const result = token ? await authAdapter.verifyToken(token) : null;
    if (!result) return res.status(401).json({ error: "unauthorized" });
    req.user = { userId: result.userId, email: result.email, token };
    next();
  };
}
