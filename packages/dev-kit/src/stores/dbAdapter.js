import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { AppError, Errors } from "@game-portal/errors";
import { MemoryAsyncGameStateRepo } from "@game-portal/data/memory/MemoryAsyncGameStateRepo.js";
import { MemoryRoomStore } from "@game-portal/data/memory/MemoryRoomStore.js";
import { MemoryGameStateRepo } from "@game-portal/data/memory/MemoryGameStateRepo.js";

/**
 * Load a single developer-written database adapter file (`--db-adapter <file>`).
 * Supports:
 *   - `onEvent(stream, payload, meta)` for streaming persistence (`game.finished`, `match.completed`, `score.submitted`, `session.events`)
 *   - optional repository overrides (`asyncGames`, `scores`, `rooms`, `gameStates`) with automatic Memory fallback
 */
export async function loadDbAdapter(adapterPath) {
  const resolved = path.resolve(adapterPath);
  let mod;
  try {
    mod = await import(pathToFileURL(resolved).href);
  } catch (err) {
    throw new AppError(
      Errors.DEVKIT_INVALID_OPTIONS,
      {
        field: "dbAdapter",
        path: resolved,
        reason: `Failed to import db-adapter (${err?.message ?? err}). Install packages imported by the adapter file in the project directory containing it.`,
      },
      err,
    );
  }
  const adapter = mod.default && typeof mod.default === "object" ? mod.default : mod;
  const onEvent = typeof adapter.onEvent === "function"
    ? adapter.onEvent
    : typeof mod.onEvent === "function"
      ? mod.onEvent
      : null;

  return {
    path: resolved,
    onEvent,
    asyncGames: adapter.asyncGames ?? null,
    scores: adapter.scores ?? null,
    rooms: adapter.rooms ?? null,
    gameStates: adapter.gameStates ?? null,
  };
}

export function attachDbAdapterToPublisher(publisher, dbAdapter) {
  if (!publisher || !dbAdapter?.onEvent) return () => {};
  return publisher.subscribe("*", (event, id, stream) => dbAdapter.onEvent(stream, event, { id }));
}

/**
 * Build repository overrides with safe Memory fallbacks for anything omitted in the user's file.
 */
export function buildDbBackedRepos(dbAdapter, { now = () => Date.now() } = {}) {
  const fallbackAsync = new MemoryAsyncGameStateRepo({ now });
  const fallbackRooms = new MemoryRoomStore();
  const fallbackStates = new MemoryGameStateRepo();

  let asyncGameRepo = fallbackAsync;
  if (dbAdapter?.asyncGames) {
    const custom = dbAdapter.asyncGames;
    let txLock = Promise.resolve();

    const pool = {
      connect: async () => {
        const prev = txLock;
        let releaseGate;
        txLock = new Promise((r) => {
          releaseGate = r;
        });
        await prev;
        let done = false;
        return {
          txContext: null,
          async query(sql) {
            const cmd = String(sql).trim().toUpperCase();
            if (cmd === "BEGIN" && typeof custom.begin === "function") this.txContext = await custom.begin();
            if (cmd === "COMMIT" && typeof custom.commit === "function") await custom.commit(this.txContext);
            if (cmd === "ROLLBACK" && typeof custom.rollback === "function") await custom.rollback(this.txContext);
          },
          release() {
            if (!done) {
              done = true;
              releaseGate();
            }
          },
        };
      },
    };

    asyncGameRepo = {
      pool,
      create: (m) => (custom.create ? custom.create(m) : fallbackAsync.create(m)),
      get: (id) => (custom.get ? custom.get(id) : fallbackAsync.get(id)),
      getForUpdate: (id, db) => (custom.getForUpdate ? custom.getForUpdate(id, db) : custom.get ? custom.get(id) : fallbackAsync.getForUpdate(id, db)),
      listActiveForUser: (u, g, l) => (custom.listActiveForUser ? custom.listActiveForUser(u, g, l) : fallbackAsync.listActiveForUser(u, g, l)),
      update: (id, f, db) => (custom.update ? custom.update(id, f, db) : fallbackAsync.update(id, f, db)),
      listActiveIdleSince: (c, l) => (custom.listActiveIdleSince ? custom.listActiveIdleSince(c, l) : fallbackAsync.listActiveIdleSince(c, l)),
      updateIfVersion: (id, v, f, db) => (custom.updateIfVersion ? custom.updateIfVersion(id, v, f, db) : fallbackAsync.updateIfVersion(id, v, f, db)),
      appendMove: (id, m, db) => (custom.appendMove ? custom.appendMove(id, m, db) : fallbackAsync.appendMove(id, m, db)),
    };
  }

  let scoreSubmissionRepo = null;
  let leaderboardRepo = null;
  if (dbAdapter?.scores) {
    const customScores = dbAdapter.scores;
    if (typeof customScores.create === "function") {
      scoreSubmissionRepo = {
        create: async (submission) => {
          const res = await customScores.create(submission);
          return res ?? { ...structuredClone(submission), id: randomUUID(), submittedAt: new Date(now()).toISOString() };
        },
      };
    }
    if (typeof customScores.submitLeaderboard === "function") {
      leaderboardRepo = { submitEntry: customScores.submitLeaderboard };
    }
  }

  const roomStore = dbAdapter?.rooms
    ? {
        addRoom: (id, data, ttl) => (dbAdapter.rooms.addRoom ? dbAdapter.rooms.addRoom(id, data, ttl) : fallbackRooms.addRoom(id, data, ttl)),
        getRoom: (id) => (dbAdapter.rooms.getRoom ? dbAdapter.rooms.getRoom(id) : fallbackRooms.getRoom(id)),
        delRoom: (id, hostId) => (dbAdapter.rooms.delRoom ? dbAdapter.rooms.delRoom(id, hostId) : fallbackRooms.delRoom(id, hostId)),
      }
    : null;

  const gameStateRepo = dbAdapter?.gameStates
    ? {
        saveGameState: (r, s, t) => (dbAdapter.gameStates.saveGameState ? dbAdapter.gameStates.saveGameState(r, s, t) : fallbackStates.saveGameState(r, s, t)),
        getGameState: (r) => (dbAdapter.gameStates.getGameState ? dbAdapter.gameStates.getGameState(r) : fallbackStates.getGameState(r)),
        delGameState: (r, s, t) => (dbAdapter.gameStates.delGameState ? dbAdapter.gameStates.delGameState(r, s, t) : fallbackStates.delGameState(r, s, t)),
        clearGameState: (r) => (dbAdapter.gameStates.clearGameState ? dbAdapter.gameStates.clearGameState(r) : fallbackStates.clearGameState(r)),
      }
    : null;

  return { asyncGameRepo, scoreSubmissionRepo, leaderboardRepo, roomStore, gameStateRepo };
}
