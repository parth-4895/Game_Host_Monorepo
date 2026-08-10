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

  delSocketConnection(userId) {
    !userId && err("userId needed for deleting the connection");
    this.socketregistry.delete(userId) || err("connection does not exist");
  }
}
