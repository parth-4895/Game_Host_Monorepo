// starts a match: freezes the room, gets the game running on the worker,
// then tells the players with their initial state
export class MatchService {
  constructor(roomManager, workerRouter, dispatcher, resultReceiver) {
    this.roomManager = roomManager;
    this.workerRouter = workerRouter;
    this.dispatcher = dispatcher;
    this.resultReceiver = resultReceiver;
  }

  async startMatch(roomId, userId) {
    // host check, phase and min players are enforced by the room
    const room = await this.roomManager.startMatch(roomId, userId);
    const playerIds = room.players.map((p) => p.playerId);

    let assigned;
    try {
      assigned = await this.workerRouter.assignRoom(room);
    } catch (err) {
      await this.roomManager.revertMatchStart(roomId);
      // on a timeout the worker may still have started it, best effort cleanup
      this.workerRouter.endRoom(room).catch(() => {});
      throw new Error(`the game could not be started - ${err.message}`);
    }

    // no await from here: state updates of this room must not overtake these messages
    this.dispatcher.broadcast(playerIds, "MATCH_JOINED", {
      matchId: roomId,
      roomCode: roomId,
      gameId: room.gameId,
      playerIds,
      startedAt: room.gameStartedAt,
    });
    this.resultReceiver.sendState(roomId, assigned.stateVersion, assigned.views);
  }
}
