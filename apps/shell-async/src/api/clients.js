import { createHttpClient } from "@console/shell-core";
import { supabase } from "supabase";
import { API_URL } from "../config.js";

// The shell's own login; games never see this token. Without a Supabase
// session, requests still carry the API's dev-login cookie.
async function getAccessToken() {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

export const api = createHttpClient(API_URL, getAccessToken);
