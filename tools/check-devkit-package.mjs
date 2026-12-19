// Packs @parthgoyal123/dev-kit as a tarball, audits that zero private backend files/imports ship,
// installs it into a completely isolated temp game outside the monorepo, and runs
// bundle, validate --runtime, simulate, and a live 2-player WebSocket dev-kit session.
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { execFile } from "node:child_process";

const exec = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const devKitDir = path.join(root, "packages/dev-kit");
const distUiHtml = path.join(devKitDir, "dist-ui/devkit.html");

if (!existsSync(distUiHtml)) {
  throw new Error("Missing packages/dev-kit/dist-ui/devkit.html. Run `pnpm devkit:build` first.");
}

const execNpm = (args, options) =>
  process.platform === "win32"
    ? exec("cmd.exe", ["/d", "/s", "/c", "npm", ...args], options)
    : exec("npm", args, options);

const temp = await fs.mkdtemp(path.join(os.tmpdir(), "devkit-standalone-check-"));
try {
  // 1. Pack @parthgoyal123/dev-kit using npm pack (produces a clean standard tarball)
  const packRes = await execNpm(["pack", "--pack-destination", temp], { cwd: devKitDir });
  const tgzName = packRes.stdout.trim().split(/\r?\n/).pop().trim();
  const tgzPath = path.join(temp, tgzName);

  // 2. Audit tarball contents & manifest
  const tarList = (await exec("tar", ["-tzf", tgzPath])).stdout.trim().split(/\r?\n/);
  if (!tarList.includes("package/dist-ui/devkit.html")) {
    throw new Error("Tarball is missing package/dist-ui/devkit.html");
  }
  if (tarList.some((f) => f.includes("verifyPullRequest"))) {
    throw new Error("Tarball must not include platform-only verifyPullRequest.js");
  }
  const packedPkg = JSON.parse((await exec("tar", ["-xOf", tgzPath, "package/package.json"])).stdout);
  if (packedPkg.name !== "@parthgoyal123/dev-kit") {
    throw new Error(`Unexpected package name: ${packedPkg.name}`);
  }
  for (const [dep, ver] of Object.entries(packedPkg.dependencies ?? {})) {
    if (dep.startsWith("@game-portal/") || String(ver).startsWith("workspace:")) {
      throw new Error(`Packed dev-kit has private/workspace dependency: ${dep}@${ver}`);
    }
  }
  for (const file of tarList.filter((f) => f.startsWith("package/src/") && f.endsWith(".js"))) {
    const content = (await exec("tar", ["-xOf", tgzPath, file])).stdout;
    if (/from\s+['"](?:@game-portal\/|(?:\.\.\/)+apps\/)/.test(content)) {
      throw new Error(`Packed file ${file} contains a private monorepo import`);
    }
  }
  console.log(`Tarball audit passed (${tarList.length} files, zero private imports/deps).`);

  // 3. Copy standalone Connect Four source into an isolated folder outside the monorepo
  const gameDir = path.join(temp, "external-connect-four");
  await fs.mkdir(gameDir, { recursive: true });
  for (const rel of ["manifest.json", "vite.config.js", "client", "server", "test"]) {
    await fs.cp(path.join(root, "community-games/connect-four", rel), path.join(gameDir, rel), { recursive: true });
  }
  const srcPkg = JSON.parse(await fs.readFile(path.join(root, "community-games/connect-four/package.json"), "utf8"));
  srcPkg.devDependencies = {
    ...(srcPkg.devDependencies ?? {}),
    "@parthgoyal123/dev-kit": `file:${tgzPath}`,
  };
  await fs.writeFile(path.join(gameDir, "package.json"), JSON.stringify(srcPkg, null, 2));

  // 4. Install cleanly via npm outside the monorepo
  await execNpm(["install"], { cwd: gameDir });
  const cli = path.join(gameDir, "node_modules/@parthgoyal123/dev-kit/src/cli.js");
  const viteBin = path.join(gameDir, "node_modules/vite/bin/vite.js");

  // 5. Build client & test bundle -> validate --runtime -> simulate (bots + scenario)
  await exec(process.execPath, [viteBin, "build"], { cwd: gameDir });
  const releaseOut = path.join(temp, "release/1.0.0");
  await exec(process.execPath, [cli, "bundle", ".", "--out", releaseOut, "--tag", "v1.0.0"], { cwd: gameDir });
  await exec(process.execPath, [cli, "validate", releaseOut, "--tag", "v1.0.0", "--runtime"], { cwd: gameDir });
  const simBots = JSON.parse((await exec(process.execPath, [cli, "simulate", releaseOut, "--games", "2", "--moves", "100", "--seed", "42"], { cwd: gameDir })).stdout);
  if (!simBots.runs.every((r) => r.status === "ended")) throw new Error("Bot simulation did not complete");
  const simScenario = JSON.parse((await exec(process.execPath, [cli, "simulate", releaseOut, "--games", "1", "--scenario", "test/scenarios/quick-win.json"], { cwd: gameDir })).stdout);
  if (simScenario.runs[0].moves !== 7 || simScenario.runs[0].rejections !== 2) throw new Error("Scenario simulation mismatch");

  // 6. Start live dev-kit directly from the installed @parthgoyal123/dev-kit package and play a full 2-player WS match
  const smokeScript = `
    import assert from 'node:assert/strict';
    import { WebSocket } from 'ws';
    import { parseServerMessage } from '@parthgoyal123/console-sdk-shared';
    import { startDevKit } from '@parthgoyal123/dev-kit/startDevKit';

    const until = async (fn, label) => {
      for (let i = 0; i < 200; i++) { const v = fn(); if (v) return v; await new Promise(r => setTimeout(r, 20)); }
      throw new Error('Timeout: ' + label);
    };
    const call = async (base, route, session, body) => {
      const r = await fetch(base + route, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...(session ? { 'x-session': session } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      const data = await r.json(); assert.ok(r.ok, JSON.stringify(data)); return data;
    };
    const connect = async (url) => {
      const ws = new WebSocket(url), messages = [];
      ws.on('message', raw => {
        const msg = JSON.parse(raw);
        const checked = parseServerMessage(msg);
        assert.equal(checked.valid, true, 'Invalid server message ' + msg.type + ': ' + checked.error);
        messages.push(msg);
      });
      await until(() => messages.some(m => m.type === 'HANDSHAKE_COMPLETE'), 'handshake');
      return { ws, messages, send: (type, data = {}) => ws.send(JSON.stringify({ type, data, sequence: 0, timestamp: Date.now() })) };
    };

    const kit = await startDevKit({ gameDir: '.', port: 24700, players: 2, watchFiles: false });
    let p1, p2;
    try {
      const uiHtml = await (await fetch(kit.url)).text();
      assert.ok(uiHtml.includes('devkit') || uiHtml.includes('root'), 'packaged devkit UI served');
      const clientHtml = await (await fetch('http://127.0.0.1:24711')).text();
      assert.ok(clientHtml.includes('Connect Four'), 'Connect Four client served');
      const a = (await call(kit.url, '/host/session/dev-login', null, { name: 'Alice' })).session;
      const b = (await call(kit.url, '/host/session/dev-login', null, { name: 'Bob' })).session;
      const room = await call(kit.url, '/api/rooms', a, { gameId: '8b5c2d1e-4f3a-4b9c-8e7d-2a1f6c9b4d0e' });
      p1 = await connect(room.wsAuthUrl);
      const ticket = await call(kit.url, '/api/rooms/' + room.roomId + '/ticket', b, {});
      p2 = await connect(ticket.wsAuthUrl);
      p1.send('START_MATCH');
      await until(() => p2.messages.some(m => m.type === 'MATCH_JOINED'), 'match joined');
      const moves = [[p1, 3], [p2, 2], [p1, 3], [p2, 2], [p1, 3], [p2, 2], [p1, 3]];
      for (let i = 0; i < moves.length; i++) {
        const [s, col] = moves[i];
        s.send('SEND_ACTION', { actionId: 's-' + i, sequence: i + 1, payload: { col } });
        await until(() => s.messages.some(m => m.type === 'ACTION_RESULT' && m.data.actionId === 's-' + i && m.data.accepted), 'move ' + i);
      }
      const ended = await until(() => p2.messages.find(m => m.type === 'MATCH_ENDED'), 'match ended');
      assert.equal(ended.data.result.reason, 'connect_four');
      console.log('Standalone live dev-kit smoke passed:', JSON.stringify(ended.data.result));
    } finally {
      p1?.ws.terminate(); p2?.ws.terminate();
      await kit.stop();
    }
  `;
  const smokeRes = await exec(process.execPath, ["--input-type=module", "-e", smokeScript], { cwd: gameDir });
  console.log(smokeRes.stdout.trim());
  console.log("ALL standalone @parthgoyal123/dev-kit checks passed outside the monorepo.");
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
