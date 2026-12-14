// the only commands a client may send over the websocket, everything else is rejected
// and belongs to the api server (room creation reaches the game-server through the redis stream)
//
// to enable a command: add it here + add its handler in HandleMessage.js
// (it also needs a schema in CommandSchemas of @parthgoyal123/console-sdk-shared, checked at startup)
//
//   phases   - room phases in which the command is accepted ("waiting" | "PLAYING" | "ENDED")
//   hostOnly - only the room host may send it
export const WS_COMMANDS = {
  SEND_ACTION: { phases: ["PLAYING"], hostOnly: false },
  START_MATCH: { phases: ["waiting"], hostOnly: true },
  LEAVE_MATCH: { phases: ["PLAYING"], hostOnly: false }, // seat marked left, no reconnect
  GET_MATCH: { phases: ["PLAYING"], hostOnly: false }, // full state resync (eg. stateVersion gap)
  // the shell's app went to the background / came back (soft ghost now instead of after a missed
  // pong); accepted in every phase so it is never refused, it only matters during a match
  CLIENT_SUSPENDED: { phases: ["waiting", "PLAYING", "ENDED"], hostOnly: false },
  CLIENT_RESUMED: { phases: ["waiting", "PLAYING", "ENDED"], hostOnly: false },
};
