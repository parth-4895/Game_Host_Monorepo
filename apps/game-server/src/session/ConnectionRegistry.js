import { AppError, Errors } from "@game-portal/errors";

const err = (method) => {
  throw new AppError(Errors.CONNECTION_REGISTRY_ARGS, { method });
};

export class ConnectionRegistry {
  constructor() {
    this.socketregistry = new Map();
  }

  registerSocketConnection(userId, ws) {
    // used for both registering and updating the socket registry
    !(userId && ws) && err("registerSocketConnection");
    this.socketregistry.set(userId, ws);
  }

  getSocketConnection(userId) {
    return this.socketregistry.get(userId);
  }

  // a copy, safe to iterate while sockets are added or removed
  getAllSocketConnections() {
    return [...this.socketregistry.values()];
  }

  // deletes only if the given ws is still the registered one, so a late close
  // from an old socket never removes the newer socket of the same user
  // returns true if the connection was removed
  delSocketConnection(userId, ws) {
    !userId && err("delSocketConnection");
    const current = this.socketregistry.get(userId);
    if (!current || (ws && current !== ws)) {
      return false;
    }
    return this.socketregistry.delete(userId);
  }
}
