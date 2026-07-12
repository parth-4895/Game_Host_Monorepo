import { WebSocketServer } from "ws";

export class WssServer {
  constructor(
    httpServer,
    tokenVerifier,
    connectionRegister,
    handleMessage,
    handleDisconnect,
    handleError
  ) {
    this.httpServer = httpServer;
    this.wss = new WebSocketServer({ noServer: true });
    this.tokenVerifier = tokenVerifier;
    this.connectionRegister = connectionRegister;
    this.handleMessage = handleMessage;
    this.handleDisconnect = handleDisconnect;
    this.handleError = handleError;

    this.initialize();
  }

  initialize() {
    this.httpServer.on("upgrade", this.handleUpgrade.bind(this));
    this.wss.on("connection", this.handleConnection.bind(this));
  }

  async authorize(req) {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const token = url.searchParams.get("token");

    if (!token) return null;

    return await this.tokenVerifier(token);
  }

  async handleUpgrade(req, socket, head) {
    try {
      const authorizedUser = await this.authorize(req); // we have to make suere the token gives the user object
      
      if (!authorizedUser) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }

      req.user = authorizedUser;

      this.wss.handleUpgrade(req, socket, head, (connection) => {
        this.wss.emit("connection", connection, req);
      });
    } catch (err) {
      console.error("[WssServer]: error in handle upgrade", err);
      socket.destroy();
    }
  }

  async handleConnection(connection, req) {
    connection.userId = req.user.id || req.user.userId; 
    connection.isAlive = true;
    
    console.log("Connected:", connection.userId);

    await this.connectionRegister.registerSocketConnection(
      connection.userId,
      connection
    );
    
    this.registerEvents(connection);
  }

  registerEvents(connection) {

    connection.on("message", (data) => this.handleMessage(connection, data));

    connection.on("close", (code, reason) => 
      this.handleDisconnect(connection, code, reason)
    );

    connection.on("error", (err) => this.handleError(connection, err));

    connection.on("pong", () => {
      connection.isAlive = true;
    });
  }
}