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
    req.user = { userId: result.userId, email: result.email, role: result.role ?? "player", token };
    next();
  };
}

// Mount after authMiddleware. Roles live in the Supabase user's app_metadata.role
// ("admin" | "moderator"; everyone else is "player"). Set one with the service key:
//   supabaseAdmin.auth.admin.updateUserById(userId, { app_metadata: { role: "admin" } })
// The user must sign in again (or refresh the session) to pick it up.
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user?.role)) return res.status(403).json({ error: "forbidden" });
    next();
  };
}
