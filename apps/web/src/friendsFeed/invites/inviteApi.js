// src/friendsFeed/invites/inviteApi.js
import axios from "axios";

// Read the base URL via Vite's client env configuration
const BASE_URL = import.meta.env.VITE_BACKEND_URL || "";

/**
 * Sends an in-game match invite to a specific friend.
 * The sending side is a plain REST POST—a fire-and-forget one-shot action[cite: 152].
 * * @param {Object} params
 * @param {string} params.friendUserId - Target user ID 
 * @param {string} params.roomCode - Active private room code [cite: 153, 255]
 * @param {string} params.gameId - The ID of the specific game 
 * @returns {Promise<{ success: boolean, inviteId?: string }>} 
 */
export async function sendInvite({ friendUserId, roomCode, gameId }) {
  try {
    const response = await axios.post(
      `${BASE_URL}/api/invites/sendInvite`, 
      { friendUserId, roomCode, gameId },
      { withCredentials: true } // Ensures session cookies are passed along if required
    );
    
    return response.data; // Resolves to { success: boolean, inviteId?: string } 
  } catch (error) {
    console.error("Error sending invite via REST API:", error);
    throw error;
  }
}

/**
 * Responds to an incoming match invite.
 * * @param {Object} params
 * @param {string} params.inviteId 
 * @param {boolean} params.accept - True to accept, false to reject 
 * @returns {Promise<{ success: boolean }>}
 */
export async function respondToInvite({ inviteId, accept }) {
  try {
    const response = await axios.post(
      `${BASE_URL}/api/invites/respond`, 
      { inviteId, accept },
      { withCredentials: true }
    );
    
    return response.data;
  } catch (error) {
    console.error("Error responding to invite:", error);
    throw error;
  }
}