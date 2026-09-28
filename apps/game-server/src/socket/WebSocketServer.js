import { WebSocketServer } from "ws";
import { UpgradeHandler } from "../utils/upgradeHandler.js";

// makes and initialises the ws server, every ws related object is linked here
export class WssServer {
  constructor(httpServer, redisWsTokenVerifer, connectionManager, reconnectTokenRepo) {
    this.httpServer = httpServer;
    this.wss = new WebSocketServer({ noServer: true });
    this.upgradeHandler = new UpgradeHandler(this.wss, redisWsTokenVerifer, reconnectTokenRepo);
    this.connectionManager = connectionManager;

    this.initialize();
  }

  initialize() {
    this.httpServer.on("upgrade", (req, socket, head) => {
      this.upgradeHandler.handleUpgrade(req, socket, head).catch((err) => {
        console.error("[WebSocketServer]: error handling the upgrade", err);
        socket.destroy();
      });
    });

    this.wss.on("connection", (ws) => {
      this.connectionManager.handleConnection(ws).catch((err) => {
        console.error("[WebSocketServer]: error handling the connection", err);
        ws.terminate();
      });
    });
  }
}
