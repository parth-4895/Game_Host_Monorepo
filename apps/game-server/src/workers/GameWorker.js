import { BusKind } from "../bus/busSchema.js";

const DEFAULT_HEARTBEAT_MS = 1000;

// one game worker process: hosts the game instances of many rooms
// the main process only talks to it through the bus
export class GameWorker {
  #heartbeatTimer = null;

  constructor({ bus, workerId, mainChannel, gameLoader, heartbeatMs = DEFAULT_HEARTBEAT_MS }) {
    this.bus = bus;
    this.workerId = workerId;
    this.mainChannel = mainChannel;
    this.gameLoader = gameLoader;
    this.heartbeatMs = heartbeatMs;
    this.rooms = new Map(); // roomId -> room runtime
  }

  async start() {
    // TODO: room handlers (ASSIGN_ROOM, ACTION, PLAYER_STATUS, GET_SNAPSHOT, END_ROOM)
    await this.bus.start();

    // main re-assigns this worker's rooms when it sees WORKER_READY (restart recovery)
    await this.bus.publish(this.mainChannel, BusKind.WORKER_READY, {
      payload: { workerId: this.workerId },
    });

    this.#heartbeatTimer = setInterval(() => this.#sendHeartbeat(), this.heartbeatMs);
    console.log(`[GameWorker]: ${this.workerId} ready`);
  }

  async stop() {
    clearInterval(this.#heartbeatTimer);
    await this.bus.stop();
  }

  // main marks the worker down after missing heartbeats, pm2 is the one restarting it
  #sendHeartbeat() {
    this.bus
      .publish(this.mainChannel, BusKind.HEARTBEAT, {
        payload: {
          workerId: this.workerId,
          rooms: this.rooms.size,
          rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
        },
      })
      .catch((err) => console.error("[GameWorker]: heartbeat failed", err.message));
  }
}
