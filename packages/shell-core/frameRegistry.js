// Every iframe the shell launched, keyed by the frameId it put on the URL.
//
// This is what makes the postMessage bridge trustworthy: a message is only
// accepted if it comes from the exact window we created for that frameId and
// from the origin we loaded the game from. A page can't claim someone else's
// frameId, because it isn't that frame's window.

const frames = new Map();

/**
 * The origin a game may be loaded from. Games run sandboxed with
 * allow-scripts + allow-same-origin, which is only safe while the game is on
 * a different origin from the shell: the shells share apps/web's origin (and
 * its Supabase session in localStorage), so a same-origin game could lift the
 * sandbox and read the player's login. Such URLs are refused outright.
 * @param {string} frameUrl
 * @returns {string} the origin
 */
export function gameFrameOrigin(frameUrl) {
  let url;
  try {
    url = new URL(frameUrl);
  } catch {
    throw new Error(`Invalid game URL: ${frameUrl}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`Game URL must be http(s): ${frameUrl}`);
  }
  if (url.origin === globalThis.location?.origin) {
    throw new Error("A game can't be served from the platform's own origin");
  }
  return url.origin;
}

/**
 * @param {string} frameId
 * @param {{ window: Window, origin: string, gameId: string }} frame
 */
export function registerFrame(frameId, { window, origin, gameId, releaseId, resumeMatchId, onReleaseRequired }) {
  if (!frameId || !window || !origin || !gameId) {
    throw new Error("[frameRegistry] frameId, window, origin and gameId are required");
  }
  if (origin === globalThis.location?.origin) {
    throw new Error("[frameRegistry] refusing a game frame on the platform's own origin");
  }
  frames.set(frameId, { frameId, window, origin, gameId, ...(releaseId?{releaseId}:{}),
    ...(resumeMatchId?{resumeMatchId}:{}),...(onReleaseRequired?{onReleaseRequired}:{}) });
}

export function getFrame(frameId) {
  return frames.get(frameId) ?? null;
}

export function unregisterFrame(frameId) {
  frames.delete(frameId);
}

/**
 * True when a postMessage event really comes from the frame it names.
 * @param {MessageEvent} event
 * @param {string} frameId
 */
export function isFromFrame(event, frameId) {
  const frame = frames.get(frameId);
  return Boolean(frame && event.source === frame.window && event.origin === frame.origin);
}
