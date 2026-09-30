// the shell's calls to the platform api (apps/api), through the shell dev server's /api proxy
// (vite.host.config.js). The api keeps its login in cookies; so that two tabs of one browser can
// be two players, the proxy hands the session to the page (x-session) and turns it back into
// the cookie. The session lives per tab (sessionStorage).
import { ShellError } from "./GameSession.js";

const KEY = "shell.session";
const store = {
  get: () => {
    try {
      return JSON.parse(sessionStorage.getItem(KEY));
    } catch {
      return null;
    }
  },
  set: (v) => {
    try {
      if (v) sessionStorage.setItem(KEY, JSON.stringify(v));
      else sessionStorage.removeItem(KEY);
    } catch {
      // private mode: the session lasts for this page only
    }
  },
};

export function createPlatformApi({ onLoggedOut = () => {} } = {}) {
  let session = store.get(); // { user: { id, email }, session }

  async function call(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: { "x-session": session?.session ?? "", ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    let status = res.status;
    let data = await res.json().catch(() => ({}));
    // 202: the game-server answers later, poll the command result
    for (let i = 0; status === 202 && i < 40; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const poll = await fetch(data.resultUrl ?? `/api/commands/${data.requestId}`, { headers: { "x-session": session?.session ?? "" } });
      status = poll.status;
      if (status !== 202) data = await poll.json().catch(() => ({}));
    }
    if (status === 401 && url.startsWith("/api/")) {
      logout();
      onLoggedOut("Your login expired, please log in again.");
    }
    if (status >= 400) {
      const code = data.code ?? `HTTP_${status}`;
      throw new ShellError(SDK_CODE[code] ?? code, `${code}: ${MESSAGES[code] ?? "the platform refused it"}`);
    }
    return data;
  }

  async function loginWith(url, body) {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? "login failed");
    session = data;
    store.set(session);
    return session.user;
  }

  function logout() {
    session = null;
    store.set(null);
  }

  return {
    user: () => session?.user ?? null,
    login: (email, password) => loginWith("/host/session/login", { email, password }),
    devLogin: (name) => loginWith("/host/session/dev-login", { name }),
    logout,
    config: () => fetch("/host/config").then((r) => r.json()),
    ice: () =>
      fetch("/host/ice", { headers: { "x-session": session?.session ?? "", "x-user": session?.user.id ?? "" } })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),

    // rooms (the api forwards them to the game-server over the redis stream)
    async createRoom(gameId) {
      const room = await call("POST", "/api/rooms", { gameId });
      // a slow (deferred) create comes back without a ticket
      const wsAuthUrl = room.wsAuthUrl ?? (await call("POST", `/api/rooms/${room.roomId}/ticket`)).wsAuthUrl;
      return { roomId: room.roomId, wsAuthUrl };
    },
    ticket: (roomId) => call("POST", `/api/rooms/${encodeURIComponent(roomId)}/ticket`),
    leaveRoom: (roomId) => call("POST", `/api/rooms/${encodeURIComponent(roomId)}/leave`),
    kick: (roomId, targetUserId, reason) => call("POST", `/api/rooms/${encodeURIComponent(roomId)}/kick`, { targetUserId, reason }),
  };
}

// platform codes -> sdk error codes (packages/shared/error.js) where one fits
const SDK_CODE = { E2001: "ROOM_NOT_FOUND", E2002: "ROOM_FULL", E2003: "GAME_ALREADY_STARTED", E2004: "GAME_ALREADY_STARTED", HTTP_401: "SESSION_EXPIRED" };
const MESSAGES = {
  E2001: "that room does not exist",
  E2002: "that room is full",
  E2003: "that match has already started",
  E2004: "you left that match",
  E6001: "the game is not installed on the game-server (pnpm build:catalog)",
  HTTP_401: "not logged in",
};
