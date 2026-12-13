import axios from "axios";

/**
 * An axios instance for one backend (the API or the game-server).
 *
 * Auth: if `getAccessToken` yields a token it goes in the Authorization
 * header; the request is also sent withCredentials so the API's dev-login
 * cookie works when there is no token. The token is looked up per request,
 * so a refreshed session is picked up without re-creating the client.
 *
 * @param {string} baseURL
 * @param {() => Promise<string|null>} [getAccessToken]
 */
export function createHttpClient(baseURL, getAccessToken = async () => null) {
  const client = axios.create({ baseURL, withCredentials: true, timeout: 10000 });
  client.interceptors.request.use(async (config) => {
    const token = await getAccessToken();
    if (token) config.headers.Authorization = `Bearer ${token}`;
    return config;
  });
  return client;
}
