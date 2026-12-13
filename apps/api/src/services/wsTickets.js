// apps/api/src/services/wsTickets.js
import crypto from "crypto";

// one time ws ticket (20s) for the machine that holds the room
export async function issueWsTicket(wsTicketRepo, userId, roomId, wsUrl) {
  const token = crypto.randomBytes(32).toString("hex");
  await wsTicketRepo.saveToken(userId, roomId, token);
  return `${wsUrl}/ws?token=${token}`;
}
