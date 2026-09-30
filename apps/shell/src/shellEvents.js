// Tiny pub/sub so the React UI can react to things the bridge and socket
// layer see (a frame became ready, sign-in failed, socket reconnecting...).
const listeners = new Set();

/** @param {(type: string, data: unknown) => void} fn  @returns unsubscribe */
export function onShellEvent(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function emitShellEvent(type, data) {
  for (const fn of listeners) {
    try {
      fn(type, data);
    } catch (err) {
      console.error("[shellEvents] listener failed:", err);
    }
  }
}
