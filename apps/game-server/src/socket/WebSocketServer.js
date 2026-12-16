import { WebSocketServer } from "ws";
import { UpgradeHandler } from "../utils/upgradeHandler.js";
import { getLogger } from "@game-portal/observability";

const log = getLogger("connection");

// makes and initialises the ws server, every ws related object is linked here
export class WssServer {
  constructor(httpServer, redisWsTokenVerifer, connectionManager, reconnectTokenRepo, options = {}) {
    this.httpServer = httpServer;
    this.wss = new WebSocketServer({ noServer: true });
    this.upgradeHandler = new UpgradeHandler(this.wss, redisWsTokenVerifer, reconnectTokenRepo, options);
    this.connectionManager = connectionManager;
    this.wrapSocket = options.wrapSocket ?? null;

    this.initialize();
  }

  initialize() {
    this.httpServer.on("upgrade", (req, socket, head) => {
      this.upgradeHandler.handleUpgrade(req, socket, head).catch((err) => {
        log.fail(err, "upgrade handling failed");
        socket.destroy();
      });
    });

    this.wss.on("connection", (ws) => {
      const target = this.wrapSocket ? this.wrapSocket(ws) : ws;
      this.connectionManager.handleConnection(target).catch((err) => {
        log.fail(err, "connection handling failed", { userId: target.userId, roomId: target.roomId });
        target.terminate();
      });
    });
  }

  async stop() {
    for(const socket of this.wss.clients)socket.terminate();
    await new Promise(resolve=>this.wss.close(resolve));
  }
}
