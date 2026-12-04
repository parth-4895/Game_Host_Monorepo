// the shell's calls to the platform api (apps/api). Two ways to log in:
// - the /play/ page (index.html, served under apps/web): pass getAccessToken and baseUrl. The
//   player's Supabase session (shared with apps/web) goes as a Bearer token straight to the api.
// - the dev host page (host.html): through the shell dev server's /api proxy
//   (vite.host.config.js). The api keeps its login in cookies; so that two tabs of one browser
//   can be two players, the proxy hands the session to the page (x-session) and turns it back
//   into the cookie. The session lives per tab (sessionStorage).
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

export function createPlatformApi({ onLoggedOut = () => {}, baseUrl = "", getAccessToken = null } = {}) {
  let session = getAccessToken ? null : store.get(); // { user: { id, email }, session }

  async function authHeaders() {
    if (!getAccessToken) return { "x-session": session?.session ?? "" };
    const token = await getAccessToken();
    return token ? { authorization: `Bearer ${token}` } : {};
  }

  async function call(method, url, body) {
    const res = await fetch(baseUrl + url, {
      method,
      credentials: getAccessToken ? "include" : "same-origin",
      headers: { ...(await authHeaders()), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    let status = res.status;
    let data = await res.json().catch(() => ({}));
    // 202: the game-server answers later, poll the command result
    for (let i = 0; status === 202 && i < 40; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const poll = await fetch(baseUrl + (data.resultUrl ?? `/api/commands/${data.requestId}`), {
        credentials: getAccessToken ? "include" : "same-origin",
        headers: await authHeaders(),
      });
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
    // STUN/TURN config (+ short-lived TURN credentials): the api on /play/, the dev host server
    // on the dev page; null = the transport's defaults
    ice: () =>
      getAccessToken
        ? call("GET", "/api/rtc/ice").catch(() => null)
        : fetch("/host/ice", { headers: { "x-session": session?.session ?? "", "x-user": session?.user.id ?? "" } })
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null),

    // the game catalog (apps/api games table)
    getGame: (gameId) => call("GET", `/api/games/${encodeURIComponent(gameId)}`),
    getRelease: (gameId) => call('GET',`/api/games/${encodeURIComponent(gameId)}/release`),
    getRoomRelease: (roomId) => call('GET',`/api/rooms/${encodeURIComponent(roomId)}/release`),

    // rooms (the api forwards them to the game-server over the redis stream)
    async createRoom(gameId, expectedReleaseId) {
      const room = await call("POST", "/api/rooms", { gameId, ...(expectedReleaseId?{expectedReleaseId}:{}) });
      // a slow (deferred) create comes back without a ticket
      const wsAuthUrl = room.wsAuthUrl ?? (await call("POST", `/api/rooms/${room.roomId}/ticket`)).wsAuthUrl;
      return { ...room, wsAuthUrl };
    },
    ticket: (roomId) => call("POST", `/api/rooms/${encodeURIComponent(roomId)}/ticket`),
    leaveRoom: (roomId) => call("POST", `/api/rooms/${encodeURIComponent(roomId)}/leave`),
    kick: (roomId, targetUserId, reason) => call("POST", `/api/rooms/${encodeURIComponent(roomId)}/kick`, { targetUserId, reason }),

    // the player
    getUser: () => call("GET", "/api/users/getUser"),
    getPublicProfile: (userId) => call("GET", `/api/users/${encodeURIComponent(userId)}`),
    energy: () => call("GET", "/api/users/getEnergy"),
    inviteToRoom: (roomCode, targetUserId) => call("POST", "/api/invites/room", { targetUserId, roomCode }),

    // public matchmaking
    startMatchmaking: (gameId, criteria) => call("POST", "/api/matchmaking/join", { gameId, criteria }),
    pollMatchmaking: (ticketId) => call("GET", `/api/matchmaking/${encodeURIComponent(ticketId)}`),
    cancelMatchmaking: (ticketId) => call("POST", "/api/matchmaking/cancel", { ticketId }),

    // singleplayer runs
    startSession: (gameId, expectedReleaseId) => call("POST", "/api/singleplayer/sessions", { gameId, ...(expectedReleaseId?{expectedReleaseId}:{}) }),
    endSession: (sessionId, body) => call("POST", `/api/singleplayer/sessions/${encodeURIComponent(sessionId)}/end`, body),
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
