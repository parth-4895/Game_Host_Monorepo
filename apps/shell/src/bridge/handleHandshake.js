import { sessions } from "../session/sessionStore";
import { tokenValidator } from "../session/tokenValidator";

export const handleHandshake = async (data, source, origin) => {
  const { token, frameId, roomCode, clientId } = data;

  const existingSession = sessions.get(frameId);

  // If a session already exists for this frameId, ensure the source window is the same (prevent spoofing)
  if (existingSession) {
    if (source !== existingSession.iframeWindow) {
      console.error(`Spoofing attempt detected! frameId ${frameId} does not match source window.`);
    }
    return;
  }

  // Validate the client token
  const isTokenValid = await tokenValidator(token, clientId);
  // Note: If you want to enforce token validation, you can uncomment this:
  // if (!isTokenValid) {
  //   console.error("Handshake failed: Invalid token");
  //   return;
  // }

  // Store the new session mapping frameId to session data
  sessions.set(frameId, {
    frameId: frameId,
    token: token,
    userId: "string", // Can be updated when actual user profile is loaded
    clientId: clientId,
    roomCode: roomCode || null,
    iframeWindow: source, // Save the iframe window proxy to post messages back
    socketId: null,
    connectedAt: Date.now(),
    phase: "PRE_MATCH_SETUP"
  });
};