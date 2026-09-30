import { createHttpClient } from "@console/shell-core";
import { supabase } from "supabase";
import { API_URL, GAME_SERVER_URL } from "../config.js";

// The shell's own login. Games never see this token; the shell attaches it
// to every backend call it makes on a game's behalf. Without a Supabase
// session, requests still carry the API's dev-login cookie.
async function getAccessToken() {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

export const api = createHttpClient(API_URL, getAccessToken);
export const gameServer = createHttpClient(GAME_SERVER_URL, getAccessToken);
