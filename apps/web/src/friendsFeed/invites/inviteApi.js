import { fetchClient } from "../../api/client";

export async function sendInvite({ friendUserId, roomCode, gameId }) {
  await fetchClient("/api/invites/send", { 
    method: "POST", 
    body: JSON.stringify({ friendUserId, roomCode, gameId }) 
  });
  
  // Mock response matches ResponseSchemas.SEND_INVITE
  return {
    success: true
  };
}

export async function respondToInvite({ inviteId, accept }) {
  await fetchClient("/api/invites/respond", { 
    method: "POST", 
    body: JSON.stringify({ inviteId, accept }) 
  });
  return { success: true };
}