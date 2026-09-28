// redis pub/sub channels between the main process and the game workers of one machine
export const channels = {
  // main -> one worker: ASSIGN_ROOM, ACTION, PLAYER_STATUS, GET_SNAPSHOT, END_ROOM
  workerIn: (machineId, workerId) => `bus:${machineId}:worker:${workerId}:in`,
  // all workers -> main: results, events, replies, WORKER_READY and HEARTBEAT
  mainIn: (machineId) => `bus:${machineId}:main:in`,
};
