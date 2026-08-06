import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";

export function authController({ supabasePublic, supabaseAdmin }) {
  console.log("supabasePublic:", supabasePublic);
  console.log("supabaseAdmin:", supabaseAdmin);
  async function login(req, res) {
    const { email, password } = req.body;
    const { data, error } = await supabasePublic.auth.signInWithPassword({
      email,
      password,
    });
    if (error) {
      console.log("Error with login");
      return res.status(401).json({ error: error.message });
    }

    res.json({ token: data.session.access_token, user: data.user });
  }

  async function signup(req, res) {
    const { email, password } = req.body;
    const { data, error } = await supabaseAdmin.auth.createClient(
      email,
      password,
      (email_confirm = true),
    );

    if (error) {
      return res.status(401).json({ error: error.message });
    }

    res.json({ user: data.user });
  }

  async function verify(req, res) {
    const token = req.headers.authorization?.split(" ")[1];
    const {
      data: { user },
      error,
    } = await supabaseAdmin.auth.getUser(token);

    if (error) {
      return res.status(401).json({ error: error.message });
    }

    res.json(user);
  }
  return { login, signup, verify };
}
