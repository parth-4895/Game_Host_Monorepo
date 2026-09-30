import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const processEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (!/^(PATH|COLOR|EDITOR|LANG|LC_|LS_|SSH_|SYSTEMD_|TERM|USER|XDG|ProgramFiles|SystemDrive|SystemRoot|windir|APPDATA|LOCALAPPDATA|ALLUSERSPROFILE|PUBLIC|HOMEDRIVE|HOMEPATH|TEMP|TMP|PSModulePath|ONEDRIVE|COMPUTERNAME|USERPROFILE|USERNAME|OS|PROCESSOR_)/i.test(key)) {
      processEnv[key] = value;
    }
  }

  return {
    plugins: [react()],
    // Served under apps/web's origin at /play/ so it shares web's Supabase
    // session (localStorage is per origin): no token ever changes hands.
    // In dev, web's Vite server proxies /play/ to this server on 5174.
    base: '/play/',
    server: { port: 5174, strictPort: true },
    define: {
      'process.env': processEnv,
      'process': { env: processEnv }
    }
  }
})
