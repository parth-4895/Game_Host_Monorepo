/**
 * The URL a game iframe is loaded from. The SDK reads frameId (and roomCode,
 * when joining one) from these query params and sends them back in its
 * handshake. Nothing secret goes here: the URL is visible to the game.
 *
 * @param {string} frameUrl  the game's page, from games.metadata.frameUrl
 * @param {{ frameId: string, roomCode?: string|null }} params
 */
export function buildFrameUrl(frameUrl, { frameId, roomCode = null }) {
  const url = new URL(frameUrl);
  url.searchParams.set("frameId", frameId);
  if (roomCode) url.searchParams.set("roomCode", roomCode);
  return url.toString();
}
