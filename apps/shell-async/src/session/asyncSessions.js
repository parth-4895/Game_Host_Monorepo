// One session per async game iframe, keyed by frameId.
// { frameId, gameId, userId, ready, watch: { matchId, version } | null }
const store = new Map();

export const asyncSessions = {
  set(frameId, data) {
    store.set(frameId, { userId: null, ready: false, watch: null, ...data, frameId });
  },
  get(frameId) {
    return store.get(frameId) ?? null;
  },
  patch(frameId, fields) {
    const session = store.get(frameId);
    if (session) store.set(frameId, { ...session, ...fields });
  },
  remove(frameId) {
    store.delete(frameId);
  },
  getAll() {
    return Array.from(store.values());
  },
};
