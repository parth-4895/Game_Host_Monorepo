import { AppError, Errors, toAppError } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";

const log = getLogger("upgrade");
const WS_PATH = "/ws";

export class UpgradeHandler {
  constructor(wss, redisWsTokenVerifer, reconnectTokenRepo) {
    this.wss = wss;
    this.redisWsTokenVerifer = redisWsTokenVerifer;
    this.reconnectTokenRepo = reconnectTokenRepo;
  }

  // two ways in, both single use:
  //   ?token=<ticket>   one time ws ticket issued by the api server
  //   ?resume=<token>   reassumption token from HANDSHAKE_COMPLETE (reconnect without the api)
  // attaches the userId and roomId to the socket and hands it to the connection event
  async handleUpgrade(request, socket, head) {
    let userData;
    let via;
    try {
      const url = new URL(request.url, `http://${request.headers.host}`);
      if (url.pathname !== WS_PATH) {
        throw new AppError(Errors.WS_INVALID_PATH, { path: url.pathname });
      }
      const ticket = url.searchParams.get("token");
      const resume = url.searchParams.get("resume");

      if (ticket) {
        via = "ticket";
        userData = await this.redisWsTokenVerifer.consumeToken(ticket);
      } else if (resume && this.reconnectTokenRepo) {
        via = "resume";
        userData = await this.reconnectTokenRepo.consumeToken(resume);
      } else {
        throw new AppError(Errors.WS_TOKEN_MISSING);
      }
      if (!userData?.userId || !userData?.roomId) {
        throw new AppError(Errors.WS_TOKEN_DATA_INVALID, { via });
      }
    } catch (err) {
      // the http 401 carries only the code
      const error = toAppError(err);
      log.fail(error, "upgrade refused", { ip: request.socket?.remoteAddress }, "info");
      socket.write(`HTTP/1.1 401 Unauthorized\r\nX-Error-Code: ${error.code}\r\n\r\n`);
      socket.destroy();
      return;
    }

    log.debug({ userId: userData.userId, roomId: userData.roomId, via }, "upgrade accepted");
    this.wss.handleUpgrade(request, socket, head, (ws) => {
      ws.userId = userData.userId;
      ws.roomId = userData.roomId;
      this.wss.emit("connection", ws, request);
    });
  }
}
