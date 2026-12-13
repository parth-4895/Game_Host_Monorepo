// the login + signup page of the dev shell (http://localhost:5180/auth.html).
//   log in:  POST /host/session/login            (vite.host.config.js: api login -> { user, session })
//   sign up: POST /api/auth/devs/signup          (creates the Supabase account and the profile), then the same login
// On success the session goes where the game page (host.html, platformApi.js) looks for it
// (sessionStorage "shell.session", one per tab, so two tabs can be two players) and the page moves on.
import { useState } from "react";

const KEY = "shell.session"; // platformApi.js
const NEXT = "/host.html";

async function post(url, body) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `the server answered ${res.status}`);
  return data;
}

async function login(email, password) {
  const session = await post("/host/session/login", { email, password }); // { user: { id, email }, session }
  try {
    sessionStorage.setItem(KEY, JSON.stringify(session));
  } catch {
    throw new Error("This browser blocks storage for the page, so the login cannot be kept.");
  }
  window.location.assign(NEXT);
}

const MESSAGES = {
  "Invalid login credentials": "Wrong email or password.",
  "A user with this email address has already been registered": "That email already has an account. Log in instead.",
};

export default function AuthPage() {
  const [mode, setMode] = useState("login"); // "login" | "signup"
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const email = String(f.get("email")).trim();
    const password = String(f.get("password"));
    setError("");
    setBusy(true);
    try {
      if (mode === "signup") {
        const username = String(f.get("username")).trim();
        await post("/api/auth/devs/signup", { email, password, username, displayName: username });
      }
      await login(email, password);
    } catch (err) {
      setError(MESSAGES[err.message] ?? err.message);
      setBusy(false);
    }
  }

  const signup = mode === "signup";
  return (
    <main className="auth">
      <div className="brand"><span className="logo" aria-hidden="true">▶</span> Game Portal</div>
      <section className="card">
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={!signup} className={!signup ? "on" : ""} onClick={() => { setMode("login"); setError(""); }}>Log in</button>
          <button role="tab" aria-selected={signup} className={signup ? "on" : ""} onClick={() => { setMode("signup"); setError(""); }}>Sign up</button>
        </div>
        <form onSubmit={submit} key={mode}>
          {signup && <input name="username" placeholder="username" autoComplete="nickname" minLength={3} maxLength={24} pattern="[A-Za-z0-9_\-]+" title="letters, digits, - and _" required />}
          <input name="email" type="email" placeholder="email" autoComplete="username" required />
          <input name="password" type="password" placeholder="password" autoComplete={signup ? "new-password" : "current-password"} minLength={signup ? 8 : undefined} required />
          <button className="primary" type="submit" disabled={busy}>{busy ? "…" : signup ? "Create account" : "Log in"}</button>
        </form>
        <p className="error" role="alert">{error}</p>
        <p className="hint">{signup ? "Already have an account?" : "New here?"}{" "}
          <button className="link" onClick={() => { setMode(signup ? "login" : "signup"); setError(""); }}>{signup ? "Log in" : "Sign up"}</button>
        </p>
      </section>
    </main>
  );
}
