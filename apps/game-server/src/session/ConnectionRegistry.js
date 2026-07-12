const err = (msg) => {
  throw new Error(`[ConnectionRegistry]: ${msg}`);
};

export class ConnectionRegistry {
  constructor() {
    this.socketregistry = new Map();
  }

  registerSocketConnection(userId, wsId) {
    // used for both registering and updating the socket registry
    !(userId && wsId) && err("userId and wsId needed for registering");
    this.socketregistry.set(userId, wsId);
  }

  getSocketConnection(userId) {
    !userId && err("userId needed for getting the connection");
    return this.socketregistry.get(userId) || err("connection does not exist");
  }

  delSocketConnection(userId) {
    !userId && err("userId needed for deleting the connection");
    this.socketregistry.delete(userId) || err("connection does not exist");
  }
}
