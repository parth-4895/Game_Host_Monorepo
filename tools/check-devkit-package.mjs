// Packs @game-portal/dev-kit into a tarball, audits exports/bundle cleanliness,
// installs it cleanly into an isolated external game folder, and verifies:
//   1. `console-game init --with-api` + `bundle` + `validate --runtime` + `simulate`
//   2. Parth zero-config mode (`startDevKit`) with two WebSocket clients
//   3. Decoupled Server (`@game-portal/dev-kit/server`) + Custom API via HTTP/SSE bridge (`@game-portal/dev-kit/client`, zero Redis!) + Direct Client SDK (`@game-portal/dev-kit/game-client`) + reconnect/resume!
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const devKitDir = path.join(root, "packages/dev-kit");

const execNpm = (args, options) =>
  process.platform === "win32"
    ? exec("cmd.exe", ["/d", "/s", "/c", "npm", ...args], options)
    : exec("npm", args, options);

// Build @game-portal/dev-kit dist/ + ui/panes/ + vendor/
await exec(process.execPath, [path.join(devKitDir, "scripts/buildPackage.mjs")], { cwd: devKitDir });

const temp = await fs.mkdtemp(path.join(os.tmpdir(), "devkit-package-audit-"));
try {
  // 1. Pack @game-portal/dev-kit into an isolated tarball
  const packRes = await execNpm(["pack", "--pack-destination", temp], { cwd: devKitDir });
  const tgzName = packRes.stdout.trim().split(/\r?\n/).pop().trim();
  const tgzPath = path.join(temp, tgzName);

  const tarList = (await exec("tar", ["-tzf", tgzPath])).stdout.trim().split(/\r?\n/);
  for (const required of [
    "package/dist/cli.js",
    "package/dist/server.js",
    "package/dist/GameClient.js",
    "package/dist/IframeClient.js",
    "package/dist/GameServerClient.js",
    "package/ui/panes/devkit.html",
    "package/vendor/game-plugin-sdk/GamePluginContract.js",
  ]) {
    if (!tarList.includes(required)) throw new Error(`Tarball missing required file: ${required}`);
  }
  const pkgJson = JSON.parse((await exec("tar", ["-xOf", tgzPath, "package/package.json"])).stdout);
  if (pkgJson.name !== "@game-portal/dev-kit") throw new Error(`Unexpected package name: ${pkgJson.name}`);

  // 2. Scaffold a brand-new external game folder and install only the packed tarball + zod
  const gameDir = path.join(temp, "external-starter-game");
  await fs.mkdir(gameDir, { recursive: true });
  await exec(process.execPath, [path.join(devKitDir, "dist/cli.js"), "init", gameDir, "--with-api"]);

  const externalPkg = JSON.parse(await fs.readFile(path.join(gameDir, "package.json"), "utf8"));
  externalPkg.dependencies["@game-portal/dev-kit"] = `file:${tgzPath}`;
  await fs.writeFile(path.join(gameDir, "package.json"), JSON.stringify(externalPkg, null, 2));

  await execNpm(["install"], { cwd: gameDir });

  // 3. Test bundle -> validate --runtime -> simulate inside external folder
  const cli = path.join(gameDir, "node_modules/@game-portal/dev-kit/dist/cli.js");
  const releaseOut = path.join(temp, "release/1.0.0");
  await exec(process.execPath, [cli, "bundle", ".", "--out", releaseOut, "--tag", "v1.0.0"], { cwd: gameDir });
  await exec(process.execPath, [cli, "validate", releaseOut, "--tag", "v1.0.0", "--runtime"], { cwd: gameDir });
  const sim = JSON.parse((await exec(process.execPath, [cli, "simulate", releaseOut, "--games", "2"], { cwd: gameDir })).stdout);
  assert.ok(sim.runs.every((r) => r.status === "ended"), "Expected starter game simulation to finish cleanly");

  // 4. Smoke test BOTH modes from external folder using installed package imports
  const smokeScript = `
    import assert from "node:assert/strict";
    import fs from "node:fs/promises";
    import { createStandaloneGameServer } from "@game-portal/dev-kit/server";
    import { createGameServerClient } from "@game-portal/dev-kit/client";
    import { createGameClient } from "@game-portal/dev-kit/game-client";
    import { startDevKit } from "@game-portal/dev-kit/startDevKit";

    const manifest = JSON.parse(await fs.readFile("./manifest.json", "utf8"));

    // A) Decoupled Server + HTTP/SSE Bridge Client + Direct GameClient (zero Redis!)
    const server = await createStandaloneGameServer({
      gameDir: ".",
      port: "auto",
      store: "memory",
      bridgeToken: "audit-bridge-token",
      wsAuthSecret: "audit-jwt-secret",
      watchFiles: false,
    });
    const apiConnector = createGameServerClient({
      url: server.bridgeUrl,
      bridgeToken: "audit-bridge-token",
      wsAuthSecret: "audit-jwt-secret",
    });
    const events = [];
    const unsub = await apiConnector.onEvent("game.finished", (ev) => events.push(ev));

    const c1 = createGameClient();
    const c2 = createGameClient();
    try {
      const h = await apiConnector.health();
      assert.equal(h.status, "ok");

      const r1 = await apiConnector.createRoom({ gameId: manifest.gameId, userId: "00000000-0000-4000-8000-000000000001" });
      const r2 = await apiConnector.mintJoinUrl({ roomId: r1.roomId, userId: "00000000-0000-4000-8000-000000000002" });

      await c1.connect(r1.wsAuthUrl);
      await c2.connect(r2.wsAuthUrl);
      await c1.startMatch();

      // Test automatic network drop -> ?resume= recovery in GameClient
      c1.simulateDisconnect();
      await new Promise((r) => c1.on("RECONNECTED", r));

      const endedPromise = new Promise((r) => c2.on("MATCH_ENDED", r));
      await c1.sendAction({ pick: 10 });
      await c2.sendAction({ pick: 3 });
      const ended = await endedPromise;
      assert.equal(ended.result.winnerId, "00000000-0000-4000-8000-000000000001");

      for (let i = 0; i < 100 && events.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(events.length, 1);
      assert.equal(events[0].result.winnerId, "00000000-0000-4000-8000-000000000001");
      console.log("External Server + HTTP/SSE Bridge + Direct GameClient + Resume OK");
    } finally {
      unsub?.();
      c1.close();
      c2.close();
      await apiConnector.stop();
      await server.stop();
    }

    // B) Zero-Config Dashboard dev mode + iframe-client subpath check
    await import("@game-portal/dev-kit/iframe-client");
    const kit = await startDevKit({ gameDir: ".", port: "auto", mode: "dashboard", watchFiles: false });
    try {
      const html = await (await fetch(kit.url)).text();
      assert.ok(html.includes("Game Host Dev-Kit Settings"));
      const settings = await (await fetch(kit.url + "/__dev/settings")).json();
      assert.equal(settings.manifest.displayName, manifest.displayName);
      const clientHtml = await (await fetch(kit.clientUrl)).text();
      assert.ok(clientHtml.includes(manifest.displayName));
      console.log("External Zero-Config Dashboard Mode OK");
    } finally {
      await kit.stop();
    }
  `;

  const smokeRes = await exec(process.execPath, ["--input-type=module", "-e", smokeScript], { cwd: gameDir });
  console.log(smokeRes.stdout.trim());
  console.log("ALL standalone @game-portal/dev-kit package checks passed outside the monorepo.");
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
