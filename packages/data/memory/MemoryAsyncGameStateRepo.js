import { randomUUID } from "node:crypto";
import { AsyncGameStateRepository } from "../interfaces/AsyncGameStateRepository.js";
import { jsonCopy } from "./ttlMap.js";

// The production API service can run unchanged, including CAS + move-log transactions.
// One lock covers all writes/transactions; drafts commit together or are discarded.
export class MemoryAsyncGameStateRepo extends AsyncGameStateRepository {
  #tail = Promise.resolve();
  #store = { matches: {}, moves: {} };
  constructor({ now = () => Date.now() } = {}) {
    super(); this.now = now;
    this.pool = { connect: async () => {
      const unlock = await this.#lock();
      const client = { store: null, query: async command => {
        if (command === "BEGIN") client.store = jsonCopy(this.#store);
        else if (command === "COMMIT") { this.#store = client.store; client.store = null; }
        else if (command === "ROLLBACK") client.store = null;
        else throw new Error("Memory async transactions accept BEGIN/COMMIT/ROLLBACK only");
      }, release: unlock };
      return client;
    } };
  }
  async #lock() {
    const previous = this.#tail;
    let release; this.#tail = new Promise(resolve => { release = resolve; });
    await previous; return release;
  }
  async #use(db, fn) {
    if (db?.store) return jsonCopy(fn(db.store));
    const release = await this.#lock();
    try { return jsonCopy(fn(this.#store)); } finally { release(); }
  }
  create(input) {
    return this.#use(null, store => {
      const now = this.now(), matchId = input.matchId ?? randomUUID();
      return store.matches[matchId] = { ...jsonCopy(input), matchId, gameVersion: input.gameVersion ?? null,
        status: "active", resignedIds: [], winnerIds: [], version: 0, moveCount: 0,
        createdAt: now, updatedAt: now, completedAt: null };
    });
  }
  get(id) { return this.#use(null, s => s.matches[id] ?? null); }
  getForUpdate(id, db) { return this.#use(db, s => s.matches[id] ?? null); }
  listActiveForUser(userId, gameId, limit = 50) {
    return this.#use(null, s => Object.values(s.matches).filter(m => m.gameId === gameId && m.status === "active" && m.playerIds.includes(userId))
      .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit));
  }
  listActiveIdleSince(cutoff, limit = 100) {
    return this.#use(null, s => Object.values(s.matches).filter(m => m.status === "active" && m.updatedAt < cutoff)
      .sort((a, b) => a.updatedAt - b.updatedAt).slice(0, limit));
  }
  #update(store, id, fields) {
    const old = store.matches[id]; if (!old) return null;
    const { status, resignedIds, winnerIds, currentTurnUserId, state, version, moveCount } = jsonCopy(fields);
    return store.matches[id] = { ...old, status, resignedIds, winnerIds, currentTurnUserId, state, version, moveCount,
      updatedAt: this.now(), completedAt: status === "completed" ? old.completedAt ?? this.now() : null };
  }
  update(id, fields, db) { return this.#use(db, s => this.#update(s, id, fields)); }
  updateIfVersion(id, expected, fields, db) {
    return this.#use(db, s => s.matches[id]?.version === expected ? this.#update(s, id, fields) : null);
  }
  appendMove(id, move, db) {
    return this.#use(db, s => {
      const moves = s.moves[id] ??= [];
      if (moves.some(m => m.seq === move.seq)) throw new Error("Duplicate async move sequence");
      moves.push(jsonCopy(move)); return null;
    });
  }
}
