// apps/api/src/routes/users.js
// Ported from apps/server/src/http/routes/user.js
// Uses injected authMiddleware + UserService/EnergyService instead of the old
// tokenValidator (which was not a real Express middleware and imported Supabase directly).

import { Router } from 'express';

export function usersRoutes({ authMiddleware, userService, energyService }) {
  const router = Router();

  // GET /api/users/getUser
  router.get('/getUser', authMiddleware, async (req, res) => {
    try {
      const { userId } = req.user; // set by authMiddleware
      const user = await userService.getPlayerProfile(userId);
      return res.json(user);
    } catch (error) {
      console.error('[GET /getUser]', error);
      if (error.message === 'User not found') {
        return res.status(404).json({ error: 'Profile not found' });
      }
      return res.status(500).json({ error: 'Internal Server Error' });
    }
  });

  // GET /api/users/getEnergy
  router.get('/getEnergy', authMiddleware, async (req, res) => {
    try {
      const { userId } = req.user; // set by authMiddleware
      const energy = await energyService.getEnergyStatus(userId);
      return res.json(energy);
    } catch (error) {
      console.error('[GET /getEnergy]', error);
      if (error.message === 'User energy status not found') {
        return res.status(404).json({ error: 'Energy status not found' });
      }
      return res.status(500).json({ error: 'Internal Server Error' });
    }
  });

  return router;
}
