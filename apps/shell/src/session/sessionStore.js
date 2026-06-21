// // SessionData shape:
// export const sessionDataSchema=
// {
//   frameId: "uuid",
//   userId: "string",
//   clientId: "uno",
//   roomCode: "ABC123",
//   iframeWindow: WindowProxy,  // ref to postMessage to
//   socketId: "string",
//   connectedAt: timestamp,
//   phase
// }
const sessions = new Map();
const ValidPhase = new Set(["PRE_MATCH", "LOBBY", "IN_ROOM", "IN_MATCH"]);

function set(frameId, sessionData) {
  if (!frameId) {
    throw Error("[sessionStore] : invalid or not defined frameID");
  }
  session.set(frameId, {
    ...sessionData,
    frameId,
    phase: sessionData.phase ?? "pre_match_setup",
    roomCode: sessionData.roomCode ?? null,
    matchId: sessionData.matchId ?? null,
  });
}

function get(frameId) {
  return sessions.get(frameId) ?? null;
}

function remove(frameId) {
  sessions.delete(frameId);
}

function getAll() {
  return Array.from(sessions.values());
}

function getByRoomCode(roomCode) {
  if (!roomCode) return [];
  const result = [];
  for (const session of _sessions.values()) {
    if (session.roomCode === roomCode) {
      result.push(session);
    }
  }
  return result;
}
function updatePhase(frameId, phase) {
  if (!VALID_PHASES.has(phase)) {
    throw new Error(`[SessionStore]: invalid phase "${phase}"`);
  }
  const session = _sessions.get(frameId);
  if (!session) {
    console.error(
      `[SessionStore]: updatePhase called for unknown frameId ${frameId}`,
    );
    return;
  }
  sessions.set(frameId, { ...session, phase });
}

function updatePhaseByRoomCode(roomCode, phase) {
  if (!VALID_PHASES.has(phase)) {
    throw new Error(`[SessionStore]: invalid phase "${phase}"`);
  }
  if (!roomCode) {
    console.error(
      "[SessionStore]: updatePhaseByRoomCode called with no roomCode",
    );
    return;
  }
  for (const session of _sessions.values()) {
    if (session.roomCode === roomCode) {
      sessions.set(session.frameId, { ...session, phase });
    }
  }
}

function patch(frameId, fields) {
  const session = _sessions.get(frameId);
  if (!session) {
    console.error(
      `[SessionStore]: patch called for unknown frameId ${frameId}`,
    );
    return;
  }
  sessions.set(frameId, { ...session, ...fields });
}

function has(frameId) {
  return sessions.has(frameId);
}

function size() {
  return sessions.size;
}

function clear() {
  sessions.clear();
}

export {
  // Core CRUD
  set,
  get,
  remove,
  getAll,
  // Query
  getByRoomCode,
  // Phase
  updatePhase,
  updatePhaseByRoomCode,
  // Field updates
  patch,
  // Utilities
  has,
  size,
  clear,
  // Constants
  ValidPhase,
};
