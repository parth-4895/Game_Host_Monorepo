const WS_PATH = "/ws";

export class UpgradeHandler {
  constructor(wss, redisWsTokenVerifer) {
    this.wss = wss;
    this.redisWsTokenVerifer = redisWsTokenVerifer;
  }

  // verifies and consumes the one time ws ticket issued by the api server,
  // attaches the userId and roomId to the socket and hands it to the connection event
  async handleUpgrade(request, socket, head) {
    let userData;
    try {
      const url = new URL(request.url, `http://${request.headers.host}`);
      if (url.pathname !== WS_PATH) {
        throw new Error(`[UpgradeHandler]: invalid ws path ${url.pathname}`);
      }
      const token = url.searchParams.get("token");
      if (!token) {
        throw new Error("[UpgradeHandler]: token is not present");
      }

      userData = await this.redisWsTokenVerifer.consumeToken(token);
      if (!userData?.userId || !userData?.roomId) {
        throw new Error("[UpgradeHandler]: the user data is invalid ");
      }
    } catch (err) {
      console.error(err.message);
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    this.wss.handleUpgrade(request, socket, head, (ws) => {
      ws.userId = userData.userId;
      ws.roomId = userData.roomId;
      this.wss.emit("connection", ws, request);
    });
  }
}
