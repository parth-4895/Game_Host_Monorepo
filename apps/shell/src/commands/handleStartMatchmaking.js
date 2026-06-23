import { Command } from "@console/sdk-Shared";

// Utility to wrap messages in the SDK envelope
let sequence = 0;
function createEnvelope(type, data = {}) {
  return {
    type,
    sequence: sequence++,
    timestamp: Date.now(),
    data
  };
}

export function handleStartMatchmaking(socketManager, token, criteria = {}) {
  // 1. Ensure the socket is connected (no idle sockets rule)
  // We pass the handshake payload which is required by SocketManager.connect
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

  // 2. Send the actual command. If socket is connecting, this queues safely.
  socketManager.send(createEnvelope(Command.START_MATCHMAKING, { criteria }));
}
