const err = (msg) => {
  throw new Error(`[ConnectionRegistry]: ${msg}`);
};

export class ConnectionRegistry {
  constructor() {
    this.socketregistry = new Map();
  }

  registerSocketConnection(userId, ws) {
    // used for both registering and updating the socket registry
    !(userId && ws) && err("userId and wsId needed for registering");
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
    !userId && err("userId needed for deleting the connection");
    const current = this.socketregistry.get(userId);
    if (!current || (ws && current !== ws)) {
      return false;
    }
    return this.socketregistry.delete(userId);
  }
}
