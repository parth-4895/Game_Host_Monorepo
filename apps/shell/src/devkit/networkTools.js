import { SocketManager } from '../socket/socketManager.js';

// Delays application messages, not TCP packets. Production sockets/APIs are untouched.
export function createNetworkTools({ createSocket = options => new SocketManager(options) } = {}) {
  let latency = 0;
  const sockets = new Set();
  const delay = () => latency ? new Promise(resolve => setTimeout(resolve, latency)) : Promise.resolve();
  return {
    get latency() { return latency; },
    setLatency(value) {
      if (![0, 100, 300, 1000].includes(value)) throw new Error('Choose a supported local latency');
      latency = value;
    },
    delay,
    wrapApi(api) {
      return new Proxy(api, { get(target, key) {
        const value = Reflect.get(target, key, target);
        if (typeof value !== 'function') return value;
        return async (...args) => { await delay(); const result = await value.apply(target, args); await delay(); return result; };
      } });
    },
    createSocket(options) {
      const timers = new Set();
      const due = { in: 0, out: 0 };
      let closed = false;
      const clear = () => { for (const timer of timers) clearTimeout(timer); timers.clear(); due.in = due.out = 0; };
      const schedule = (direction, callback) => {
        if (closed) return;
        const now = Date.now(), at = Math.max(now + latency, due[direction]);
        due[direction] = at;
        if (at <= now) return callback();
        const timer = setTimeout(() => { timers.delete(timer); if (!closed) callback(); }, at - now);
        timers.add(timer);
      };
      const socket = createSocket({ ...options,
        onMessage: (...args) => args[0]?.__internal ? options.onMessage(...args) : schedule('in', () => options.onMessage(...args)),
        onStateChange: state => {
          if (['reconnecting', 'disconnected', 'idle'].includes(state)) clear();
          options.onStateChange?.(state);
        },
      });
      const send = socket.send.bind(socket), disconnect = socket.disconnect.bind(socket);
      socket.send = message => schedule('out', () => send(message));
      socket.disconnect = () => { closed = true; clear(); sockets.delete(socket); disconnect(); };
      sockets.add(socket);
      return socket;
    },
    dropConnection() {
      let dropped = 0;
      for (const socket of sockets) if (socket.ws?.readyState === 1) {
        // Non-final application close: exercise the existing reconnect/resume path.
        socket.ws.close(4000, 'Local developer connection drop'); dropped++;
      }
      return dropped;
    },
  };
}
export const networkTools = createNetworkTools();
