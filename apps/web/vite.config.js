import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const processEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (!/^(PATH|COLOR|EDITOR|LANG|LC_|LS_|SSH_|SYSTEMD_|TERM|USER|XDG|ProgramFiles|SystemDrive|SystemRoot|windir|APPDATA|LOCALAPPDATA|ALLUSERSPROFILE|PUBLIC|HOMEDRIVE|HOMEPATH|TEMP|TMP|PSModulePath|ONEDRIVE|COMPUTERNAME|USERPROFILE|USERNAME|OS|PROCESSOR_)/i.test(key)) {
      processEnv[key] = value;
    }
  }

  return {
    plugins: [react(), tailwindcss()],
    // The game shells are separate apps served under this origin, so they
    // read the same Supabase session. Production must serve their builds at
    // the same paths on the same host.
    server: {
      proxy: {
        "/play/": { target: "http://localhost:5174", ws: true },
        "/play-async/": { target: "http://localhost:5175", ws: true },
      },
    },
    define: {
      "process.env": processEnv,
      "process": { env: processEnv }
    },
  };
});
