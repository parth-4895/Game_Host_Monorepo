// apps/api/src/services/PlatformScoreService.js
// Read side of the cross-game platform score. The analytics-worker's
// PlatformScoreConsumer is the only writer (from match.completed events).

export class PlatformScoreError extends Error {
  constructor(message, code = "PLATFORM_SCORE_ERROR") {
    super(message);
    this.name = "PlatformScoreError";
    this.code = code;
  }
}

const DEFAULT_TOP = 20;
const MAX_TOP = 100;

export class PlatformScoreService {
  constructor({ platformScoreRepo, userRepo }) {
    this.platformScoreRepo = platformScoreRepo;
    this.userRepo = userRepo;
  }

  /** Top players by platform score, with their public name and avatar. */
  async getTop(limit) {
    const n = Number.parseInt(limit, 10);
    const safeLimit = Number.isFinite(n) ? Math.min(Math.max(n, 1), MAX_TOP) : DEFAULT_TOP;

    let rows;
    try {
      rows = await this.platformScoreRepo.getTop(safeLimit);
    } catch (error) {
      console.error("[PlatformScoreService.getTop]", error);
      throw new PlatformScoreError("Error fetching platform ranking", "PLATFORM_SCORE_FETCH_FAILED");
    }

    const users = await this.userRepo.findManyByIds(rows.map((r) => r.userId)).catch((error) => {
      // Names are decoration; the ranking itself is still correct without them.
      console.error("[PlatformScoreService.getTop] profile lookup failed", error);
      return [];
    });

    return {
      entries: rows.map((row, i) => ({
        rank: row.rank,
        userId: row.userId,
        score: row.score,
        displayName: users[i]?.displayName ?? null,
        avatarUrl: users[i]?.avatarUrl ?? null,
      })),
    };
  }

  /** The caller's platform score; zeros if they haven't finished a match yet. */
  async getMine(userId) {
    try {
      const mine = await this.platformScoreRepo.getUserScore(userId);
      return mine ?? { score: 0, matchesPlayed: 0, wins: 0 };
    } catch (error) {
      console.error("[PlatformScoreService.getMine]", error);
      throw new PlatformScoreError("Error fetching platform score", "PLATFORM_SCORE_FETCH_FAILED");
    }
  }
}
