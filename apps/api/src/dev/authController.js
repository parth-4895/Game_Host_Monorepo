export function authController({ supabasePublic, supabaseAdmin, userRepo }) {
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

  // Creates the Supabase auth user AND the matching users row (same id), so the
  // account works with every /api endpoint immediately.
  async function signup(req, res) {
    const { email, password, username, displayName } = req.body;
    if (!email || !password || !username) {
      return res.status(400).json({ error: "email, password and username are required" });
    }

    const { data, error } = await supabaseAdmin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (error) {
      return res.status(400).json({ error: error.message });
    }

    try {
      const profile = await userRepo.createFromOAuth({
        id: data.user.id,
        email,
        username,
        displayName: displayName ?? username,
      });
      return res.status(201).json({ user: data.user, profile });
    } catch (err) {
      // Don't leave an auth user with no profile behind.
      await supabaseAdmin.auth.admin.deleteUser(data.user.id).catch(() => {});
      const status = err.name === "UserRepoConflictError" ? 409 : 500;
      return res.status(status).json({ error: err.message });
    }
  }

  async function verify(req, res) {
    const token = req.cookies.access_token;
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
