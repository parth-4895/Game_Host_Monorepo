// apps/api/src/router.js
import { authRoutes } from './dev/authRoutes.js';
import { usersRoutes } from './routes/users.js';
import { createInviteRouter } from './routes/invites.js';
import { createCircleRouter } from './routes/circles.js';
import { createGameRouter } from './routes/games.js';
import { friendsRoutes } from './routes/friends.js';
import { createLeaderboardRouter } from './routes/leaderboard.js';
import { createPlatformScoreRouter } from './routes/platform-score.js';
import { createScoresRouter } from './routes/scores.js';
import { createAsyncGamesRouter } from './routes/async-games.js';
import { createSingleplayerRouter } from './routes/singleplayer.js';
import { createMatchmakingRouter } from './routes/matchmaking.js';
import { createRtcRouter } from './routes/rtc.js';
import { env } from '@game-portal/config';
import { rateLimit } from './middleware/rateLimit.js';
import { createRoomsRouter, createCommandsRouter } from './routes/rooms.js';
import { createInternalReleaseRouter, createReleaseAdminRouter } from './routes/releases.js';

export function mountRoutes(app, deps) {
  const { authMiddleware, userService, energyService, redis } = deps;
  if (deps.releaseService) {
    app.get('/api/sdk/deprecations',authMiddleware,async(_req,res)=>{
      try{res.json({notices:await deps.releaseService.listDeprecations()});}
      catch{res.status(503).json({code:'RELEASE_UNAVAILABLE'});}
    });
    app.use('/internal/releases',createInternalReleaseRouter({releaseService:deps.releaseService,token:deps.releaseInternalToken}));
    app.use('/api/admin/releases',createReleaseAdminRouter({releaseService:deps.releaseService,authMiddleware}));
  }

  // Per-IP ceilings, checked before auth. Login/signup get a much lower one.
  app.use('/api/auth', rateLimit(redis, { name: 'auth', limit: 20, windowSec: 60 }));
  app.use('/api', rateLimit(redis, { name: 'api', limit: 600, windowSec: 60 }));

  // ── Dev-only routes (not in PRODUCTION) ───────────────────────────────────
  if (deps.NODE_ENV !== 'PRODUCTION') {
    app.use('/api/auth', authRoutes(deps));
  }

  // ── User & energy endpoints ────────────────────────────────────────────────
  app.use('/api/users', usersRoutes({ authMiddleware, userService, energyService }));

  // ── Additional route groups ────────────────────────────────────────────────
  app.use('/api/invites', createInviteRouter({ authMiddleware, inviteService: deps.inviteService }));

  app.use('/api/circles', createCircleRouter({ authMiddleware, circleService: deps.circleService }));

  app.use('/api/games', createGameRouter({ authMiddleware, gameService: deps.gameService, releaseService:deps.releaseService }));
  app.use('/api/friends', friendsRoutes({ authMiddleware, friendService: deps.friendService }));

  app.use('/api/leaderboard', createLeaderboardRouter({ authMiddleware, leaderboardService: deps.leaderboardService }));

  app.use('/api/platform-score', createPlatformScoreRouter({ authMiddleware, platformScoreService: deps.platformScoreService }));

  app.use('/api/scores', createScoresRouter({ authMiddleware, scoreService: deps.scoreService }));

  app.use('/api/async-games', createAsyncGamesRouter({ authMiddleware, asyncGameService: deps.asyncGameService, redis }));

  app.use('/api/singleplayer', createSingleplayerRouter({ authMiddleware, sessionManager: deps.sessionManager }));

  // ── Room commands for the game-server (redis streams) ─────────────────────
  app.use('/api/rooms', createRoomsRouter({
    authMiddleware,
    gameCommands: deps.gameCommands,
    roomStateRepo: deps.roomStateRepo,
    wsTicketRepo: deps.wsTicketRepo,
    releaseService: deps.releaseService,
  }));
  app.use('/api/commands', createCommandsRouter({ authMiddleware, gameCommands: deps.gameCommands }));

  app.use('/api/matchmaking', createMatchmakingRouter({ authMiddleware, matchmakingService: deps.matchmakingService }));

  app.use('/api/rtc', createRtcRouter({ authMiddleware, rtcConfig: env }));
}
