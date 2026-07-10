export class GamePopularityRepository {

  // ── WRITE SIDE ──────────────────────────────────────────────────────────

  async recordSessionStart(gameId, userId, regionCode){
    throw new Error("Method 'recordSessionStart(gameId, userId, regionCode)' not implemented")
  }
  // Called when a session starts (session_started event)
  // Updates: trending sorted set, active player counter
  // Does NOT update cumulative stats — those update on session END
  // → void

  async recordSessionEnd(gameId, userId, regionCode, durationMs, completed){
    throw new Error("Method 'recordSessionEnd(gameId, userId, regionCode, durationMs, completed)' not implemented")
  }
  // Called when a session ends (session_ended event)
  // completed: boolean — did the match reach a natural conclusion
  // Updates: cumulative session count, unique player set,
  //          total duration accumulator, completion counter
  // → void

  // ── READ SIDE — TRENDING (time-decayed, for "hot right now") ────────────

  async getTrending(scope, limit){
    throw new Error("Method 'getTrending(scope, limit)' not implemented")
  }
  // scope: 'global' | regionCode ('IN', 'ID', 'PH', 'TH', ...)
  // Uses time-decayed Redis sorted set (existing implementation)
  // → Array<{ gameId, trendingScore }>

  // ── READ SIDE — CUMULATIVE (for game catalog display) ───────────────────

  async getCumulativeStats(gameId){
    throw new Error("Method 'getCumulativeStats(gameId)' not implemented")
  }
  // → {
  //     totalSessions:      number,   // all time
  //     uniquePlayers:      number,   // all time distinct users
  //     avgSessionDurationMs: number,
  //     completionRate:     number,   // 0.0 – 1.0
  //     last30DaySessions:  number,   // rolling 30-day count
  //   }

  async getCumulativeStatsBatch(gameIds){
    throw new Error("Method 'getCumulativeStatsBatch(gameIds)' not implemented")
  }
  // Same as above but for multiple games in one call
  // Used when rendering the game catalog list
  // → Map<gameId, CumulativeStats>

  // ── READ SIDE — LIVE (for "X playing now" badge) ─────────────────────────

  async getActivePlayers(gameId){
    throw new Error("Method 'getActivePlayers(gameId)' not implemented")
  }
  // → number  (live Redis counter, not a stored stat)

  async getActivePlayersBatch(gameIds){
    throw new Error("Method 'getActivePlayersBatch(gameIds)' not implemented")
  }
  // → Map<gameId, number>

  // ── READ SIDE — COMPOSITE (for sorting/ranking the catalog) ──────────────

  async getPopularityRanking(scope, metric, limit, offset){
    throw new Error("Method 'getPopularityRanking(scope, metric, limit, offset)' not implemented")
  }
  // scope:  'global' | regionCode
  // metric: 'trending'      — time-decayed hot score
  //       | 'total_players' — unique player count all time
  //       | 'recent'        — sessions in last 30 days
  //       | 'retention'     — completion rate (quality signal)
  // → Array<{ gameId, value, rank }>
  // Powers different catalog sort modes:
  //   "Most Popular" → total_players
  //   "Trending Now" → trending
  //   "New & Hot"    → trending filtered to games < 30 days old
  //   "Top Rated"    → retention
}



/**
 * Good questions. Let me audit the repository honestly before answering.

---

## Is The Repository Lacking?

Yes. It currently measures only one thing — session starts, time-decayed. That gives you "what is trending right now" but it does not give you the full picture of popularity. Trending and popular are not the same thing and conflating them produces misleading data.

A game that launched yesterday and had 500 sessions will outscore a game that has had 50,000 sessions over six months on a time-decayed sorted set. The newcomer looks "more popular" when it is actually just newer. You need both signals separately.

---

## What Actually Measures Popularity

Popularity is multidimensional. Let me define each metric, what it tells you, and whether it belongs in this repository.

**Session count (raw, all time)**
The total number of times any player has started a session in this game since it launched. This is your absolute popularity baseline. A game with 100,000 sessions is objectively more played than one with 1,000. Not time-decayed — this is cumulative.

What it tells you: overall reach and adoption since launch.

**Unique player count**
How many distinct users have ever played this game. A game with 10,000 sessions from 500 unique players is very different from one with 10,000 sessions from 5,000 unique players. The first has a small dedicated audience. The second has broad reach but low retention.

What it tells you: breadth of adoption.

**Retention rate**
Of players who played this game at least once, what percentage came back and played it again. This is the most important quality signal. A game with 80% retention is genuinely good. A game with 5% retention is a novelty that people try once and abandon.

What it tells you: whether the game is actually worth playing, not just worth trying.

**Average session length**
How long players spend in a session. Short sessions on a game designed for long sessions means players are leaving early — a negative signal. Short sessions on a quick puzzle game are expected and neutral.

What it tells you: engagement depth, but only meaningful relative to the game's intended session length.

**Session completion rate**
What percentage of sessions reach a natural end (match completed, game won/lost) versus an abandoned session (player left mid-match). High abandonment often means the game is broken, unfun, or the matchmaking is failing.

What it tells you: quality signal and matchmaking health.

**Active player count (right now)**
How many players are in active sessions at this exact moment. This is what powers the "1,247 playing now" social proof badge. It is not a stored metric — it is a live Redis counter.

What it tells you: real-time social proof. The most persuasive signal for getting a new player to try something.

**Trending score (time-decayed)**
Your current implementation. Recent sessions weighted more heavily than old ones. Surfaces games with momentum — things people are gravitating toward right now.

What it tells you: momentum, not size. A small game everyone is suddenly playing scores higher than a large game in decline.

**Friend activity count**
How many of a specific user's friends have played this game recently. This is not a global metric — it is personalised per viewer. Already handled by `RecommendationService` reading from session history filtered by friend graph. Does not belong in this repository.

---

## What Is Game Velocity

Velocity as I defined it in the original design — `getUserGameVelocity` returning session counts per game for a specific user — was poorly named and the wrong level of abstraction for this repository.

User-level session frequency is a personal metric, not a popularity metric. It belongs in a user activity context, not a game popularity context. Its original purpose was to power the "you've been on a roll with Chess" message, which is a recommendation/engagement feature, not a popularity display feature.

The correct name for the concept is **user game affinity** — how frequently a specific user plays a specific game relative to their overall activity. This belongs in `RecommendationService` or a user activity repository, computed from session history, not in `GamePopularityRepository`.

I should not have put it here. It muddied the responsibility of the repository.

---

## The Correct Repository Design

```javascript
export class GamePopularityRepository {

  // ── WRITE SIDE ──────────────────────────────────────────────────────────

  async recordSessionStart(gameId, userId, regionCode)
  // Called when a session starts (session_started event)
  // Updates: trending sorted set, active player counter
  // Does NOT update cumulative stats — those update on session END
  // → void

  async recordSessionEnd(gameId, userId, regionCode, durationMs, completed)
  // Called when a session ends (session_ended event)
  // completed: boolean — did the match reach a natural conclusion
  // Updates: cumulative session count, unique player set,
  //          total duration accumulator, completion counter
  // → void

  // ── READ SIDE — TRENDING (time-decayed, for "hot right now") ────────────

  async getTrending(scope, limit)
  // scope: 'global' | regionCode ('IN', 'ID', 'PH', 'TH', ...)
  // Uses time-decayed Redis sorted set (existing implementation)
  // → Array<{ gameId, trendingScore }>

  // ── READ SIDE — CUMULATIVE (for game catalog display) ───────────────────

  async getCumulativeStats(gameId)
  // → {
  //     totalSessions:      number,   // all time
  //     uniquePlayers:      number,   // all time distinct users
  //     avgSessionDurationMs: number,
  //     completionRate:     number,   // 0.0 – 1.0
  //     last30DaySessions:  number,   // rolling 30-day count
  //   }

  async getCumulativeStatsBatch(gameIds)
  // Same as above but for multiple games in one call
  // Used when rendering the game catalog list
  // → Map<gameId, CumulativeStats>

  // ── READ SIDE — LIVE (for "X playing now" badge) ─────────────────────────

  async getActivePlayers(gameId)
  // → number  (live Redis counter, not a stored stat)

  async getActivePlayersBatch(gameIds)
  // → Map<gameId, number>

  // ── READ SIDE — COMPOSITE (for sorting/ranking the catalog) ──────────────

  async getPopularityRanking(scope, metric, limit, offset)
  // scope:  'global' | regionCode
  // metric: 'trending'      — time-decayed hot score
  //       | 'total_players' — unique player count all time
  //       | 'recent'        — sessions in last 30 days
  //       | 'retention'     — completion rate (quality signal)
  // → Array<{ gameId, value, rank }>
  // Powers different catalog sort modes:
  //   "Most Popular" → total_players
  //   "Trending Now" → trending
  //   "New & Hot"    → trending filtered to games < 30 days old
  //   "Top Rated"    → retention
}
```

---

## Redis Key Schema Additions

```
# Trending sorted sets — existing, unchanged
KEY:  trending:global
KEY:  trending:region:{regionCode}
TYPE: sorted set, time-decayed scores

# Active player counters — live, incremented on session start,
# decremented on session end
KEY:  active:{gameId}
TYPE: string (integer counter)
TTL:  none (managed explicitly)

# Unique player HyperLogLog — memory-efficient distinct count
# HyperLogLog gives ~0.8% error rate with fixed 12KB memory per key
# regardless of how many unique players exist
# Never grows — perfect for all-time unique player counts
KEY:  uniq:{gameId}
TYPE: HyperLogLog  (PFADD on session start, PFCOUNT to read)
TTL:  none

# Cumulative stats hash — updated on session end
KEY:  stats:{gameId}
TYPE: hash
FIELDS:
  totalSessions      integer   (HINCRBY on session end)
  totalDurationMs    integer   (HINCRBY by session duration on end)
  completedSessions  integer   (HINCRBY when completed=true)
TTL:  none

# Rolling 30-day session counter — sorted set of timestamps
# ZADD with score=timestamp, member=sessionId
# ZREMRANGEBYSCORE to trim entries older than 30 days
# ZCARD to count remaining
KEY:  sessions:30d:{gameId}
TYPE: sorted set (score=timestamp, member=sessionId)
TTL:  none (trimmed on each write)

# Regional cumulative stats
KEY:  stats:{gameId}:region:{regionCode}
TYPE: hash (same fields as stats:{gameId})
TTL:  none
```

The HyperLogLog for unique players is worth explaining. A standard Redis Set holding every userId who has ever played a game would grow unboundedly and consume significant memory for popular games. HyperLogLog is a probabilistic data structure that estimates cardinality (distinct count) within ~1% accuracy using a fixed 12KB of memory regardless of whether you have 100 or 10 million unique players. For a "unique players" display number, 1% error is completely acceptable. `PFADD userId` on session start, `PFCOUNT` to read. This is how production systems at scale handle distinct counts.

---

## Computed Stats (Not Stored Directly)

```javascript
// These are derived at read time, not stored:

avgSessionDurationMs = stats.totalDurationMs / stats.totalSessions
// Stored: totalDurationMs + totalSessions → divide on read

completionRate = stats.completedSessions / stats.totalSessions
// Stored: completedSessions + totalSessions → divide on read
```

Never store derived values if you store the components. Storing both creates consistency bugs when one gets updated and the other doesn't.

---

## What Feeds This Repository

Two event stream consumers in `analytics-worker`:

```
session_started event
  → TrendingConsumer: ZINCRBY trending sets
  → TrendingConsumer: INCR active:{gameId}
  → TrendingConsumer: PFADD uniq:{gameId} userId
  → TrendingConsumer: ZADD sessions:30d:{gameId} (then trim old entries)

session_ended event
  → PopularityConsumer: DECR active:{gameId}
  → PopularityConsumer: HINCRBY stats:{gameId} totalSessions 1
  → PopularityConsumer: HINCRBY stats:{gameId} totalDurationMs {durationMs}
  → PopularityConsumer: if completed: HINCRBY stats:{gameId} completedSessions 1
  → PopularityConsumer: same for regional stats:{gameId}:region:{regionCode}
```

These are two separate consumers with separate responsibilities. `TrendingConsumer` already exists in the current design. `PopularityConsumer` is a new addition to `analytics-worker`.

---

## Where getUserGameVelocity Goes Instead

Since it does not belong in `GamePopularityRepository`, here is where it actually belongs:

```javascript
// apps/api/src/services/RecommendationService.js

async getUserGameAffinity(userId, windowMs) {
  // Query: sessions for this user in the last windowMs
  // from session history (Postgres or Redis recent session log)
  // Returns: Map<gameId, { sessionCount, lastPlayedAt }>
  // Used internally by getRecommendationsFor() to boost
  // games the user plays regularly and surface ones they haven't tried
}
```

This lives in `RecommendationService` because it is only ever used in a recommendation context — personalised per user, not a global popularity metric. It reads from session history, which is user data, not game popularity data. The repository boundary is cleaner this way.

---

## Updated Folder Structure Entry

```
packages/data/interfaces/
└── GamePopularityRepository.js    ← revised, richer interface

apps/analytics-worker/src/consumers/
├── TrendingConsumer.js             ← existing, handles session_started trending writes
└── PopularityConsumer.js           ← NEW, handles session_ended cumulative stat writes
```

The `03-DATA-LAYER.md` document needs the Redis key schema section updated with the new keys (`active:`, `uniq:`, `stats:`, `sessions:30d:`), and the `GamePopularityRepository` interface replaced with the revised version above. Should I update the document file now?
 */