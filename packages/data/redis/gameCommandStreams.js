// redis stream keys shared by the api server (producer) and the game-server (consumer)
// - room commands the game-server main process must know about (CREATE_ROOM, KICK_PLAYER, ...);
//   realtime gameplay never goes through here
// - async match commands (ASYNC_APPLY_MOVE, ...), read by the game workers, which run the game
//
// flow (like a discord interaction):
//   api:  SET result = pending  ->  XADD command  ->  wait on its reply stream (5s)
//   game: XREADGROUP command -> run -> SET result = done -> XADD reply -> XACK
//   api:  reply in time -> answer the http request, else 202 + requestId,
//         the client then reads the result by requestId
export const GameCommandStreams = {
  // CREATE_ROOM: any game-server machine can take it
  shared: "gs:commands",
  // commands about an existing room: only the machine that holds the room (room.machineId)
  machine: (machineId) => `gs:commands:${machineId}`,
  // one reply stream per api instance
  replies: (apiInstanceId) => `gs:replies:${apiInstanceId}`,
  // result by requestId, read by the api for deferred answers and by the game-server to drop duplicates
  result: (requestId) => `gs:result:${requestId}`,
  consumerGroup: "game-servers",
  // async match commands: any game worker of any machine can take them (they are pure steps)
  async: "gs:async",
  asyncConsumerGroup: "async-workers",
};

export const COMMAND_STREAM_MAXLEN = 10000;
export const REPLY_STREAM_MAXLEN = 1000;
export const REPLY_STREAM_TTL_SEC = 3600; // reply stream of a dead api instance goes away
export const RESULT_TTL_SEC = 120;

// redis returns stream entries as a flat [field, value, field, value] array
export function fieldsToObject(fields) {
  const obj = {};
  for (let i = 0; i < fields.length; i += 2) obj[fields[i]] = fields[i + 1];
  return obj;
}
