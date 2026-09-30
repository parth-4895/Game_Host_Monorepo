// One session per game iframe, keyed by frameId. Created on a valid
// handshake, removed when the frame closes.
//
// SessionData shape:
// {
//   frameId:         "uuid",
//   gameId:          "uuid",            // the SDK's clientId
//   userId:          "uuid" | null,     // filled in when the profile loads
//   ready:           boolean,           // READY sent; commands accepted
//   phase:           Phase,
//   roomCode:        string | null,
//   matchId:         string | null,
//   ticketId:        string | null,     // matchmaking ticket
//   playSessionId:   string | null,     // open singleplayer session
//   connectedAt:     unix ms,
// }
//
// The iframe's window and origin live in @console/shell-core's frame
// registry, not here: the registry is what the message router trusts.

export const Phase = Object.freeze({
  PRE_MATCH_SETUP: "pre_match_setup",
  LOBBY: "lobby",
  IN_ROOM: "in_room",
  IN_MATCH: "in_match",
});

const VALID_PHASES = new Set(Object.values(Phase));
const store = new Map();

function set(frameId, sessionData) {
  if (!frameId) {
    throw new Error("[sessionStore]: invalid or not defined frameId");
  }
  store.set(frameId, {
    userId: null,
    ready: false,
    roomCode: null,
    matchId: null,
    ticketId: null,
    playSessionId: null,
    connectedAt: Date.now(),
    ...sessionData,
    frameId,
    phase: sessionData.phase ?? Phase.PRE_MATCH_SETUP,
  });
}

function get(frameId) {
  return store.get(frameId) ?? null;
}

function remove(frameId) {
  store.delete(frameId);
}

function getAll() {
  return Array.from(store.values());
}

function getByRoomCode(roomCode) {
  if (!roomCode) return [];
  return getAll().filter((session) => session.roomCode === roomCode);
}

function _assertPhase(phase) {
  if (!VALID_PHASES.has(phase)) {
    throw new Error(`[sessionStore]: invalid phase "${phase}"`);
  }
}

function updatePhase(frameId, phase) {
  _assertPhase(phase);
  patch(frameId, { phase });
}

function updatePhaseByRoomCode(roomCode, phase) {
  _assertPhase(phase);
  if (!roomCode) {
    console.error("[sessionStore]: updatePhaseByRoomCode called with no roomCode");
    return;
  }
  for (const session of getByRoomCode(roomCode)) {
    store.set(session.frameId, { ...session, phase });
  }
}

function patch(frameId, fields) {
  const session = store.get(frameId);
  if (!session) {
    console.error(`[sessionStore]: patch called for unknown frameId ${frameId}`);
    return;
  }
  store.set(frameId, { ...session, ...fields });
}

function has(frameId) {
  return store.has(frameId);
}

function size() {
  return store.size;
}

function clear() {
  store.clear();
}

export const sessions = {
  set,
  get,
  remove,
  getAll,
  getByRoomCode,
  updatePhase,
  updatePhaseByRoomCode,
  patch,
  has,
  size,
  clear,
};
