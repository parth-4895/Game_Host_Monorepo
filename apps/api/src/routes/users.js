// apps/api/src/routes/users.js
// (originally ported from the old apps/server, since removed)
// Uses injected authMiddleware + UserService/EnergyService instead of the old
// tokenValidator (which was not a real Express middleware and imported Supabase directly).

import { Router } from 'express';
import { UserError } from '../services/UserService.js';
import { EnergyError } from '../services/EnergyService.js';

// ---------------------------------------------------------------------------
// Maps every UserError / EnergyError code to the appropriate HTTP status code.
// ---------------------------------------------------------------------------
const ERROR_STATUS = {
  // Validation
  USER_ID_INVALID:          400,
  USERNAME_INVALID:         400,
  PROFILE_FIELD_INVALID:    400,
  PROFILE_FIELD_TOO_LARGE:  413,
  PROFILE_NO_FIELDS:        400,
  SEARCH_QUERY_INVALID:     400,

  // Existence / conflicts
  USER_NOT_FOUND:           404,
  ENERGY_NOT_FOUND:         404,
  USERNAME_TAKEN:           409,

  // Data layer
  USER_FETCH_FAILED:        500,
  USERNAME_CHECK_FAILED:    500,
  USER_SEARCH_FAILED:       500,
  PROFILE_UPDATE_FAILED:    500,
  ACCOUNT_DELETE_FAILED:    500,
  ENERGY_FETCH_FAILED:      500,
};

// Centralised error responder — keeps every catch block a one-liner.
function userErrorResponse(res, error) {
  if (error instanceof UserError || error instanceof EnergyError) {
    const status = ERROR_STATUS[error.code] ?? 400;
    return res.status(status).json({ error: error.message, code: error.code });
  }
  console.error('[users route] Unexpected error:', error);
  return res.status(500).json({ error: 'Internal Server Error' });
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------
export function usersRoutes({ authMiddleware, userService, energyService }) {
  const router = Router();

  // All user endpoints require authentication.
  router.use(authMiddleware);

  // ── Own account ────────────────────────────────────────────────────────────

  // GET /api/users/getUser
  // Path kept for the shell / console-sdk GET_USER command.
  router.get('/getUser', async (req, res) => {
    try {
      const { userId } = req.user; // set by authMiddleware
      const user = await userService.getPlayerProfile(userId);
      if (!user) {
        return res.status(404).json({ error: 'Profile not found', code: 'USER_NOT_FOUND' });
      }
      return res.json(user);
    } catch (error) {
      return userErrorResponse(res, error);
    }
  });

  // GET /api/users/getEnergy
  // Path kept for the shell / console-sdk ENERGY_STATUS command.
  router.get('/getEnergy', async (req, res) => {
    try {
      const { userId } = req.user;
      const energy = await energyService.getEnergyStatus(userId);
      return res.json(energy);
    } catch (error) {
      return userErrorResponse(res, error);
    }
  });

  // PATCH /api/users/me
  // Body: any subset of { username, displayName, avatarUrl, equippedCosmetics, gameData }
  router.patch('/me', async (req, res) => {
    try {
      const { userId } = req.user;
      const user = await userService.updateProfile(userId, req.body);
      return res.json(user);
    } catch (error) {
      return userErrorResponse(res, error);
    }
  });

  // DELETE /api/users/me
  // Soft-deletes the authenticated user's account.
  router.delete('/me', async (req, res) => {
    try {
      const { userId } = req.user;
      await userService.deleteAccount(userId);
      return res.status(204).send();
    } catch (error) {
      return userErrorResponse(res, error);
    }
  });

  // ── Lookup ─────────────────────────────────────────────────────────────────
  // NOTE: these must be defined BEFORE /:userId so they aren't matched as an ID.

  // GET /api/users/username-available?username=
  router.get('/username-available', async (req, res) => {
    try {
      const { username } = req.query;
      const available = await userService.isUsernameAvailable(username);
      return res.json({ username, available });
    } catch (error) {
      return userErrorResponse(res, error);
    }
  });

  // GET /api/users/search?q=&limit=
  router.get('/search', async (req, res) => {
    try {
      const { userId } = req.user;
      const { q, limit } = req.query;
      const users = await userService.searchUsers(q, limit, userId);
      return res.json(users);
    } catch (error) {
      return userErrorResponse(res, error);
    }
  });

  // GET /api/users/:userId
  // Another user's public profile.
  router.get('/:userId', async (req, res) => {
    try {
      const { userId } = req.params;
      const user = await userService.getPublicProfile(userId);
      return res.json(user);
    } catch (error) {
      return userErrorResponse(res, error);
    }
  });

  return router;
}
