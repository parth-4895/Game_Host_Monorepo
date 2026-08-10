import crypto from "crypto";

function generateRandomNumber() {
  return crypto.randomBytes(32).toString("hex");
}

export class WsAuthController {
  constructor(roomFinder, RedisWsTokenVeriferRepo, wsUrl) {
    this.roomFinder = roomFinder;
    this.RedisWsTokenVeriferRepo = RedisWsTokenVeriferRepo;
    this.wsUrl = wsUrl;

    this.generateTicket = this.generateTicket.bind(this);
  }
  async generateTicket(req, res) {
    try {
      const { userId } = req.user;
      const { roomId } = req.body.room;
      const room = this.roomFinder.getRoomVaccancy(roomId);

      if (!room) {
        return res.status(403).json({
          message:
            "Room does not exist, is full, or is not in the waiting phase.",
        });
      }

      const token = generateRandomNumber();

      await this.RedisWsTokenVeriferRepo.saveToken(userId, roomId, token);

      res.status(200).json({ wsAuthUrl: `${this.wsUrl}/ws?token=${token}` });
    } catch (error) {
      console.error("[WsAuthController]:", error);
      res.status(500).json({ message: "Failed to generate the auth ticket" });
    }
  }
}
