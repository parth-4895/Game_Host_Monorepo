#!/usr/bin/env node
// pnpm error E2001   -> what that code means
// pnpm error         -> every code, grouped by range
// pnpm error room    -> codes whose name or description mention "room"
import { ERRORS_BY_CODE } from "./errorCatalog.js";

const RANGES = {
  E1: "connection & websocket messages",
  E2: "rooms",
  E3: "matches & actions",
  E4: "game workers & bus",
  E5: "room commands (api -> stream -> game-server)",
  E6: "games, plugins & catalog",
  E7: "redis / data layer",
  E8: "webrtc transport",
  E9: "unexpected",
};

const print = (e) => {
  console.log(`\n${e.code}  ${e.key}   (http ${e.status}${e.retryable ? ", retryable" : ""})`);
  console.log(`  ${e.message}`);
};

const arg = process.argv[2];
const all = Object.values(ERRORS_BY_CODE);

if (!arg) {
  let range = null;
  for (const e of all) {
    const r = e.code.slice(0, 2);
    if (r !== range) {
      range = r;
      console.log(`\n── ${r}xxx ${RANGES[r] ?? ""} ${"─".repeat(40)}`);
    }
    console.log(`  ${e.code}  ${e.key}`);
  }
  console.log("\nrun `pnpm error <code>` for the description");
} else if (ERRORS_BY_CODE[arg.toUpperCase()]) {
  print(ERRORS_BY_CODE[arg.toUpperCase()]);
} else {
  const q = arg.toLowerCase();
  const hits = all.filter((e) => e.key.toLowerCase().includes(q) || e.message.toLowerCase().includes(q));
  if (!hits.length) {
    console.log(`no error code or description matches "${arg}"`);
    process.exit(1);
  }
  hits.forEach(print);
}
