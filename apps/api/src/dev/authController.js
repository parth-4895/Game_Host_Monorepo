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
    const { access_token, refresh_token } = data.session;
    res.cookie("access_token", access_token, {
      httpOnly: true,
      maxAge: 300 * 1000,
    });
    res.cookie("refresh_token", refresh_token, {
      httpOnly: true,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    res.json({ message: "loggin successfull", user: data.user });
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
    let token = req.cookies.access_token;
    console.log(token);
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
