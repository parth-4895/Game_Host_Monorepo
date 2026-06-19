export const sessions = new Map()

// SessionData shape:
export const sessionDataSchema=
{
  frameId: "uuid",
  userId: "string",
  clientId: "uno",
  roomCode: "ABC123",
  iframeWindow: WindowProxy,  // ref to postMessage to
  socketId: "string",
  connectedAt: timestamp,
  phase
}