import { Command } from "@console/sdk-Shared";

let sequence = 0;
function createEnvelope(type, data = {}) {
  return { type, sequence: sequence++, timestamp: Date.now(), data };
}

export function handleCreateRoom(socketManager, token, isPrivate, maxPlayers, settings) {
  // 1. Ensure socket is connected (No idle socket rule)
  socketManager.connect({
    type: "HANDSHAKE",
    sequence: sequence++,
    timestamp: Date.now(),
    data: {
      v: 1,
      token,
      frameId: crypto.randomUUID(),
      clientId: "game_client",
      roomCode: null,
      sdkVersion: "1.0.0"
    }
  });

  // 2. Send the create room command
  socketManager.send(createEnvelope(Command.CREATE_ROOM, { isPrivate, maxPlayers, settings }));
}
