import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
let pg;
try {
  pg = req("pg");
} catch {
  pg = req("../../../packages/data/node_modules/pg/lib/index.js");
}

const { Pool } = pg;

const CONNECTION_STRING =
  process.env.DATABASE_URL ??
  "postgres://gamehost:gamehost_dev_password@127.0.0.1:5432/gamehost_ttt";

const USE_SSL =
  /^(1|true|require)$/i.test(process.env.DATABASE_SSL ?? "") ||
  /[?&]sslmode=(require|verify-ca|verify-full)/i.test(CONNECTION_STRING) ||
  /supabase\.(co|com)/i.test(CONNECTION_STRING);

let pool = null;

export function getPool() {
  if (!pool) {
    pool = new Pool({
      connectionString: CONNECTION_STRING,
      max: 10,
      ...(USE_SSL ? { ssl: { rejectUnauthorized: false } } : {}),
    });
    pool.on("error", (err) => {
      console.error("[postgres-adapter] idle pool error:", err.message);
    });
  }
  return pool;
}

export async function ensureSchema() {
  const db = getPool();
  await db.query(`
    CREATE TABLE IF NOT EXISTS ttt_matches (
      match_id TEXT PRIMARY KEY,
      game_id UUID NOT NULL,
      version TEXT NOT NULL,
      reason TEXT NOT NULL,
      winner_id TEXT NULL,
      player_ids JSONB NOT NULL,
      board JSONB NULL,
      move_count INT NOT NULL DEFAULT 0,
      transport_used TEXT NOT NULL DEFAULT 'websocket',
      ended_at TIMESTAMPTZ NOT NULL,
      raw_event JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS ttt_events (
      id BIGSERIAL PRIMARY KEY,
      stream_name TEXT NOT NULL,
      message_id TEXT NULL,
      payload JSONB NOT NULL,
      recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_ttt_events_stream_msg
      ON ttt_events (stream_name, message_id)
      WHERE message_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS ttt_scores (
      id BIGSERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      game_id UUID NOT NULL,
      leaderboard_type TEXT NOT NULL DEFAULT 'wins',
      score NUMERIC NOT NULL,
      submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

export async function closePool() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

export default {
  async onEvent(stream, payload, meta = {}) {
    await ensureSchema();
    const db = getPool();
    const messageId = meta?.id ? String(meta.id) : null;

    await db.query(
      `INSERT INTO ttt_events (stream_name, message_id, payload)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (stream_name, message_id) WHERE message_id IS NOT NULL DO NOTHING`,
      [stream, messageId, JSON.stringify(payload)],
    );

    if (stream === "game.finished") {
      await db.query(
        `INSERT INTO ttt_matches (
           match_id, game_id, version, reason, winner_id,
           player_ids, board, move_count, transport_used, ended_at, raw_event
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, 'websocket', to_timestamp($9 / 1000.0), $10::jsonb)
         ON CONFLICT (match_id) DO UPDATE SET
           reason = EXCLUDED.reason,
           winner_id = EXCLUDED.winner_id,
           board = EXCLUDED.board,
           move_count = EXCLUDED.move_count,
           raw_event = EXCLUDED.raw_event`,
        [
          payload.matchId,
          payload.gameId,
          payload.version ?? "1.0.0",
          payload.reason ?? "completed",
          payload.result?.winnerId ?? null,
          JSON.stringify(payload.playerIds ?? []),
          JSON.stringify(payload.finalState?.board ?? null),
          Number(payload.finalState?.moveCount ?? 0),
          Number(payload.endedAt ?? Date.now()),
          JSON.stringify(payload),
        ],
      );
    }

    if (stream === "score.submitted" && payload?.userId && payload?.gameId) {
      await db.query(
        `INSERT INTO ttt_scores (user_id, game_id, leaderboard_type, score)
         VALUES ($1, $2, $3, $4)`,
        [payload.userId, payload.gameId, payload.leaderboardType ?? "wins", Number(payload.value ?? 0)],
      );
    }
  },
};
