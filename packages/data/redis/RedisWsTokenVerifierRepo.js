import { AppError, Errors } from "@game-portal/errors";

//getRoomData fucntion used in inviteService.createRoomInvite function.
//If name change required, change it there as well
export class ReddisWsTokenVerifierRepo {
  constructor(reddisclient) {
    this.redis = reddisclient;
  }

  async saveToken(userId, roomId, token, ttl = 20) {
    if (!userId || !roomId || !token) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "saveToken", userId, roomId });
    }
    const key = `wsAuthToken:${token}`;
    const result = await this.redis.set(key, JSON.stringify({ userId, roomId }), "EX", ttl);
    if (result !== "OK") {
      throw new AppError(Errors.REDIS_WRITE_FAILED, { key: "wsAuthToken:*", result });
    }
  }

  // single use: the ticket is deleted as it is read
  async consumeToken(token) {
    if (!token) {
      throw new AppError(Errors.WS_TOKEN_MISSING);
    }
    const result = await this.redis.getdel(`wsAuthToken:${token}`);
    if (!result) {
      throw new AppError(Errors.WS_TICKET_INVALID);
    }
    const output = JSON.parse(result);
    if (!output.userId || !output.roomId) {
      throw new AppError(Errors.WS_TOKEN_DATA_INVALID, { kind: "ticket" });
    }
    return output;
  }
}
