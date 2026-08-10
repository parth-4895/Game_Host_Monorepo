export class UpgradeHandler {
  constructor(wss, redisWsTokenVerifer) {
    this.wss = wss;
    this.redisWsTokenVerifer = redisWsTokenVerifer;
    this.redisSessionRepo = redisSessionRepo;
  }

  async handleUpgrade(request, socket, head) {
    try {
      const url = new URL(request.url, `http://${request.headers.host}`);
      const token = url.searchParams.get("token");
      if (!token) {
        throw new Error("[UpgradeHandler]: token is not present");
      }

      const userData = await this.redisWsTokenVerifer.consumeToken(token);
      if (!userdata) {
        throw new Error("[UpgradeHandler]: the user data is invalid ");
      }
      this.wss.handleUpgrade(request, socket, head, (ws) => {
        ws.userId = userData.userId;
        ws.roomId = userData.roomId;
        this.wss.emit("connection", ws);
      });
    } catch (err) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
    }
  }
}
