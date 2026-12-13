// game.finished -> chess.matches + chess.moves, in one transaction.
// Safe to redeliver: the stream entry id is unique, so an event that is already saved changes nothing.
import { StreamConsumer, Streams } from "@game-portal/data";
import { toChessRows } from "./toChessRows.js";

const MATCH_COLUMNS = ["room_code", "stream_id", "white_id", "black_id", "winner_id", "result", "reason", "move_count", "final_board", "game_version", "ended_at"];

export class ChessStoreConsumer extends StreamConsumer {
  constructor({ redis, pool, ...opts }) {
    super({ redis, stream: Streams.GAME_FINISHED, group: "chess-store", ...opts });
    this.pool = pool;
  }

  async handle(event, messageId) {
    const rows = toChessRows(event);
    if (!rows) return; // another game's match, or one that ended without a result
    const match = { ...rows.match, stream_id: messageId };
    const { moves } = rows;

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const inserted = await client.query(
        `INSERT INTO chess.matches (${MATCH_COLUMNS.join(", ")})
         VALUES (${MATCH_COLUMNS.map((_, i) => `$${i + 1}`).join(", ")})
         ON CONFLICT (stream_id) DO NOTHING
         RETURNING id`,
        MATCH_COLUMNS.map((c) => match[c]),
      );
      const saved = inserted.rowCount === 1;
      if (saved && moves.length) {
        await client.query(
          `INSERT INTO chess.moves (match_id, ply, san, from_sq, to_sq)
           SELECT $1, * FROM unnest($2::int[], $3::text[], $4::text[], $5::text[])`,
          [inserted.rows[0].id, moves.map((m) => m.ply), moves.map((m) => m.san), moves.map((m) => m.from_sq), moves.map((m) => m.to_sq)],
        );
      }
      await client.query("COMMIT");
      if (saved) this.log(`saved match ${match.room_code}: ${match.result} by ${match.reason}, ${match.move_count} moves`);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err; // left pending: the base class retries, then parks it in game.finished.dead
    } finally {
      client.release();
    }
  }
}
