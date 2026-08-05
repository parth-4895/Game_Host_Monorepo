function authMiddleware(authAdapter) {
  return async (req, res, next) => {
    const token = req.headers.authorization?.replace('Bearer ', '');
    const result = await authAdapter.verifyToken(token);
    if (!result) return res.status(401).json({ error: 'unauthorized' });
    req.user = { userId: result.userId, email: result.email, token };
    next();
  };
}

module.exports = { authMiddleware };