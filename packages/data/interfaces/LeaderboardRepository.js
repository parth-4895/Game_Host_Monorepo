export class LeaderboardRepository {
  // type: 'score' | 'wins' | 'time' | 'streak'
  // For 'time': lower is better — implementation inverts for ZRANK
  async submitEntry(userId, gameId, type, value, metadata)
    // → void  (Redis ZADD NX/GT + Postgres history row)

  async getGlobal(gameId, type, limit, offset)
    // → Array<{ userId, value, rank, metadata }>

  async getFriendRanking(userId, gameId, type, friendIds)
    // → Array<{ userId, value, rank, metadata }>
    // V1: multiple ZRANK calls (fine for friend sets ≤8)
    // V2: ZINTERSTORE if friend counts grow

  async getUserRank(userId, gameId, type)
    // → { rank: number, value: number } | null

  async getUserHistory(userId, gameId, type, limit)
    // → Array<{ value, timestamp, metadata }>
    // Served from Postgres, not Redis
}