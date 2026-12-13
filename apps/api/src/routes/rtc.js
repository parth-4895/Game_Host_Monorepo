// apps/api/src/routes/rtc.js
// GET /api/rtc/ice -> { iceServers, iceTransportPolicy } for the logged-in player
// (the /play/ shell asks before it connects a game; TURN credentials expire, see TURN_TTL_SEC)
import { Router } from 'express';
import { iceConfigFor } from '../services/iceConfig.js';

export function createRtcRouter({ authMiddleware, rtcConfig }) {
  const router = Router();
  router.use(authMiddleware);

  router.get('/ice', (req, res) => {
    res.set('Cache-Control', 'no-store'); // the credential is per user and short-lived
    return res.json(iceConfigFor(req.user.userId, rtcConfig));
  });

  return router;
}
