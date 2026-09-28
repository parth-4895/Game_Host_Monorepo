// apps/api/src/services/UserService.js
// Backed by PostgresUserRepo (injected), which owns the snake_case <-> camelCase
// mapping and the Redis profile cache.

import { UserRepoConflictError, UserRepoNotFoundError } from '@game-portal/data/postgres/PostgresUserRepo.js';

export class UserError extends Error {
  constructor(message, code = "USER_ERROR") {
    super(message);
    this.name = "UserError";
    this.code = code;
  }
}

const UUID_RE      = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USERNAME_RE  = /^[a-zA-Z0-9_]{3,20}$/;
const DISPLAY_MAX  = 32;
const URL_MAX      = 2048;
const JSON_MAX_KB  = 5;
const SEARCH_MIN   = 2;

/*
  PlayerProfile (own profile):
    userId, username, displayName, isGuest, avatarUrl, level, equippedCosmetics, gameData

  PublicProfile (anyone else's):
    userId, username, displayName, avatarUrl, level
*/

export class UserService {
  constructor({ userRepo }) {
    this.userRepo = userRepo;
  }

  // -- Private helpers -------------------------------------------------------

  _toProfile(user) {
    return {
      userId:            user.id,
      username:          user.username,
      displayName:       user.displayName,
      isGuest:           user.isGuest,
      avatarUrl:         user.avatarUrl,
      level:             user.level,
      equippedCosmetics: user.equippedCosmetics,
      gameData:          user.gameData,
    };
  }

  _toPublicProfile(user) {
    return {
      userId:      user.id,
      username:    user.username,
      displayName: user.displayName,
      avatarUrl:   user.avatarUrl,
      level:       user.level,
    };
  }

  _assertUserId(userId) {
    if (!userId || !UUID_RE.test(userId)) {
      throw new UserError("userId must be a valid uuid", "USER_ID_INVALID");
    }
  }

  _assertUsername(username) {
    if (typeof username !== "string" || !USERNAME_RE.test(username)) {
      throw new UserError(
        "username must be 3-20 characters: letters, numbers and underscores",
        "USERNAME_INVALID"
      );
    }
  }

  _assertSmallObject(value, field) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new UserError(`${field} must be an object`, "PROFILE_FIELD_INVALID");
    }
    if (Buffer.byteLength(JSON.stringify(value)) > JSON_MAX_KB * 1024) {
      throw new UserError(`${field} must be at most ${JSON_MAX_KB} KB`, "PROFILE_FIELD_TOO_LARGE");
    }
  }

  /**
   * Validate and normalise a profile patch. Only whitelisted keys survive.
   */
  _sanitizeProfileUpdate(fields) {
    if (!fields || typeof fields !== "object") {
      throw new UserError("Request body must be an object", "PROFILE_FIELD_INVALID");
    }
    const clean = {};

    if ("username" in fields) {
      this._assertUsername(fields.username);
      clean.username = fields.username;
    }
    if ("displayName" in fields) {
      const name = typeof fields.displayName === "string" ? fields.displayName.trim() : "";
      if (name.length === 0 || name.length > DISPLAY_MAX) {
        throw new UserError(`displayName must be 1-${DISPLAY_MAX} characters`, "PROFILE_FIELD_INVALID");
      }
      clean.displayName = name;
    }
    if ("avatarUrl" in fields) {
      const url = fields.avatarUrl;
      if (url !== null) {
        let parsed;
        try { parsed = new URL(url); } catch { parsed = null; }
        if (!parsed || !["http:", "https:"].includes(parsed.protocol) || url.length > URL_MAX) {
          throw new UserError("avatarUrl must be an http(s) URL or null", "PROFILE_FIELD_INVALID");
        }
      }
      clean.avatarUrl = url;
    }
    if ("equippedCosmetics" in fields) {
      this._assertSmallObject(fields.equippedCosmetics, "equippedCosmetics");
      clean.equippedCosmetics = fields.equippedCosmetics;
    }
    if ("gameData" in fields) {
      this._assertSmallObject(fields.gameData, "gameData");
      clean.gameData = fields.gameData;
    }

    if (Object.keys(clean).length === 0) {
      throw new UserError(
        "Provide at least one of: username, displayName, avatarUrl, equippedCosmetics, gameData",
        "PROFILE_NO_FIELDS"
      );
    }
    return clean;
  }

  // -- Read / query ----------------------------------------------------------

  /**
   * The full profile for a user, or null if they don't exist.
   * Returns null rather than throwing because other services
   * (LeaderboardService, FriendService) call this and check `if (!user)`.
   */
  async getPlayerProfile(userId) {
    let user;
    try {
      user = await this.userRepo.findById(userId);
    } catch (error) {
      console.error("[UserService.getPlayerProfile]", error);
      throw new UserError("Error fetching user", "USER_FETCH_FAILED");
    }
    return user ? this._toProfile(user) : null;
  }

  /**
   * Another user's public profile (no gameData, cosmetics or guest flag).
   */
  async getPublicProfile(userId) {
    this._assertUserId(userId);
    let user;
    try {
      user = await this.userRepo.findById(userId);
    } catch (error) {
      console.error("[UserService.getPublicProfile]", error);
      throw new UserError("Error fetching user", "USER_FETCH_FAILED");
    }
    if (!user) {
      throw new UserError("User not found", "USER_NOT_FOUND");
    }
    return this._toPublicProfile(user);
  }

  async isUsernameAvailable(username) {
    this._assertUsername(username);
    try {
      return await this.userRepo.isUsernameAvailable(username);
    } catch (error) {
      console.error("[UserService.isUsernameAvailable]", error);
      throw new UserError("Error checking username", "USERNAME_CHECK_FAILED");
    }
  }

  /**
   * Partial, case-insensitive username search. The caller is excluded.
   */
  async searchUsers(query, limit = 20, requesterId = null) {
    const q = typeof query === "string" ? query.trim() : "";
    if (q.length < SEARCH_MIN) {
      throw new UserError(`Search query must be at least ${SEARCH_MIN} characters`, "SEARCH_QUERY_INVALID");
    }
    const n = Number.parseInt(limit, 10);
    const safeLimit = Number.isFinite(n) && n > 0 ? n : 20;

    try {
      const users = await this.userRepo.searchByUsername(q, safeLimit);
      return users
        .filter(u => u.id !== requesterId)
        .map(u => this._toPublicProfile(u));
    } catch (error) {
      console.error("[UserService.searchUsers]", error);
      throw new UserError("Error searching users", "USER_SEARCH_FAILED");
    }
  }

  // -- Mutations -------------------------------------------------------------

  /**
   * Update the caller's own profile. Returns the updated PlayerProfile.
   */
  async updateProfile(userId, fields) {
    const clean = this._sanitizeProfileUpdate(fields);
    try {
      const user = await this.userRepo.updateProfile(userId, clean);
      return this._toProfile(user);
    } catch (error) {
      if (error instanceof UserRepoConflictError) {
        throw new UserError("Username is already taken", "USERNAME_TAKEN");
      }
      if (error instanceof UserRepoNotFoundError) {
        throw new UserError("User not found", "USER_NOT_FOUND");
      }
      console.error("[UserService.updateProfile]", error);
      throw new UserError("Error updating profile", "PROFILE_UPDATE_FAILED");
    }
  }

  /**
   * Soft-delete the caller's account.
   */
  async deleteAccount(userId) {
    let deleted;
    try {
      deleted = await this.userRepo.softDelete(userId);
    } catch (error) {
      console.error("[UserService.deleteAccount]", error);
      throw new UserError("Error deleting account", "ACCOUNT_DELETE_FAILED");
    }
    if (!deleted) {
      throw new UserError("User not found", "USER_NOT_FOUND");
    }
    return 1;
  }
}
