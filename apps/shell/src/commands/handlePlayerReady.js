let sequence = 0;

export function handlePlayerReady(socketManager, ready) {
  socketManager.send({
    type: "PLAYER_READY",
    sequence: sequence++,
    timestamp: Date.now(),
    data: { ready }
  });
}
