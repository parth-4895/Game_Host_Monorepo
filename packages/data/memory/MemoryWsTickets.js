import { AppError, Errors } from "@game-portal/errors";
import { TtlMap } from "./ttlMap.js";

export class MemoryWsTickets {
  constructor({ entries = new TtlMap() } = {}) {
    this.entries = entries;
  }

  async saveToken(userId, roomId, token, ttl = 20) {
    if (!userId || !roomId || !token) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "saveToken", userId, roomId });
    }
    this.entries.set(this.#key(token), { userId, roomId }, ttl);
  }

  async consumeToken(token) {
    if (!token) {
      throw new AppError(Errors.WS_TOKEN_MISSING);
    }
    const ticket = this.entries.take(this.#key(token));
    if (!ticket) {
      throw new AppError(Errors.WS_TICKET_INVALID);
    }
    if (!ticket.userId || !ticket.roomId) {
      throw new AppError(Errors.WS_TOKEN_DATA_INVALID, { kind: "ticket" });
    }
    return ticket;
  }

  #key(token) {
    return `wsAuthToken:${token}`;
  }
}
