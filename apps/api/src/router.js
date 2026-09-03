// apps/api/src/router.js
import { authRoutes } from './dev/authRoutes.js';
import { usersRoutes } from './routes/users.js';
import { createInviteRouter } from './routes/invites.js';

export function mountRoutes(app, deps) {
  const { authMiddleware, userService, energyService } = deps;

  // ── Dev-only routes (not in PRODUCTION) ───────────────────────────────────
  if (deps.NODE_ENV !== 'PRODUCTION') {
    app.use('/api/auth', authRoutes(deps));
  }

  // ── User & energy endpoints ────────────────────────────────────────────────
  app.use('/api/users', usersRoutes({ authMiddleware, userService, energyService }));

  // ── Additional route groups ────────────────────────────────────────────────
  app.use('/api/invites', createInviteRouter({ authMiddleware, inviteService: deps.inviteService }));

  // app.use('/api/circles', circleRoutes({ authMiddleware, circleService }));
  // app.use('/api/friends', friendRoutes({ authMiddleware, friendGraphRepo }));
}
