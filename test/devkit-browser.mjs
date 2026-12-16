import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { launchChrome, until } from "./helpers/chrome.mjs";
import { startLayer } from "../packages/dev-kit/src/layers/startLayer.js";
import { startDevKit } from "../packages/dev-kit/src/startDevKit.js";

const chessDir = path.resolve("games/chess-classic");

// Ensure chess client assets exist for static serving
execFileSync("pnpm", ["--dir", chessDir, "build"], { stdio: "inherit" });

const chrome = await launchChrome();

try {
  console.log("1) Headless Chrome check: Settings Dashboard (default mode)...");
  const runtime = await startLayer("all", {
    gameDir: chessDir,
    port: "auto",
    store: "memory",
    topology: "single",
    wsAuthSecret: "browser-verify-secret",
  });

  try {
    const dashTab = await chrome.page(runtime.url);
    await until(async () => {
      const state = await dashTab.evaluate(`({
        title: document.getElementById('gameTitle')?.textContent?.trim(),
        pill: document.getElementById('statusPill')?.textContent?.trim(),
        delay: document.getElementById('delayInput')?.value,
        runtimeText: document.getElementById('runtimeInfo')?.textContent,
      })`);
      return state?.title === "Chess" && state?.pill === "ready" ? state : null;
    }, "Dashboard initial SSE + settings load");

    await dashTab.evaluate(`document.querySelector('#delayPresets button[data-ms="300"]').click()`);
    await until(async () => {
      const msg = await dashTab.evaluate(`document.getElementById('saveMsg')?.textContent?.trim()`);
      return msg === "Active: 300 ms";
    }, "Delay preset 300 ms applied");

    const settings = await fetch(`${runtime.url}/__dev/settings`).then((r) => r.json());
    assert.equal(settings.delayMs, 300);

    await dashTab.evaluate(`document.getElementById('healthBtn').click()`);
    const healthText = await until(async () => {
      return dashTab.evaluate(`(() => {
        const el = document.getElementById('healthOut');
        return el && !el.hidden && el.textContent.includes('ok') ? el.textContent : null;
      })()`);
    }, "On-demand health check result");
    const parsedHealth = JSON.parse(healthText);
    assert.equal(parsedHealth.status, "ok");

    const infoText = await dashTab.evaluate(`document.getElementById('runtimeInfo')?.textContent || ''`);
    assert.ok(infoText.includes("jwt"), `Expected WS auth mode in runtimeInfo, got: ${infoText}`);
    console.log("PASS Dashboard UI (SSE pill ready, 300 ms preset PATCH, on-demand health)");
  } finally {
    await runtime.stop();
  }

  console.log("2) Headless Chrome check: Multi-pane UI (--panes mode)...");
  const panesDev = await startDevKit({
    gameDir: chessDir,
    port: "auto",
    mode: "panes",
    watchFiles: false,
    players: 2,
  });

  try {
    const panesTab = await chrome.page(panesDev.url);
    const frameCount = await until(async () => {
      return panesTab.evaluate(`(() => {
        const frames = document.querySelectorAll('iframe');
        return frames.length >= 2 ? frames.length : null;
      })()`);
    }, "Multi-pane player iframes mounted");
    assert.ok(frameCount >= 2);

    const cfg = await fetch(`${panesDev.url}/__dev/config.json`).then((r) => r.json());
    assert.equal(cfg.slots.length, 2);

    // Confirm Player 1 slot pane loads and mounts the Chess iframe inside player.html
    const slot1Origin = cfg.slots[0].origin;
    const slot2Origin = cfg.slots[1].origin;
    const slot1Loaded = await until(async () => {
      return panesTab.evaluate(`document.querySelector('iframe')?.src`, slot1Origin).catch(() => null);
    }, "Slot 1 player shell iframe mounted");
    const slot2Loaded = await until(async () => {
      return panesTab.evaluate(`document.querySelector('iframe')?.src`, slot2Origin).catch(() => null);
    }, "Slot 2 player shell iframe mounted");
    assert.ok(slot1Loaded && slot2Loaded);

    // Wait for Chess client to render inside Player 1 & Player 2 inner iframes and complete a real move
    const gameOrigin = new URL(cfg.frameUrl).origin;
    await until(async () => {
      const btnText = await panesTab.evaluate(
        `document.getElementById('createRoom')?.textContent?.trim()`,
        gameOrigin,
        slot1Origin,
      ).catch(() => null);
      return btnText === "Create a room";
    }, "Chess UI ready in Slot 1 nested iframe");

    await panesTab.evaluate(`document.getElementById('createRoom').click()`, gameOrigin, slot1Origin);

    const roomCode = await until(async () => {
      const code = await panesTab.evaluate(
        `document.getElementById('roomCode')?.textContent?.trim()`,
        gameOrigin,
        slot1Origin,
      ).catch(() => null);
      return code && code.length >= 4 ? code : null;
    }, "Chess room created in Slot 1");

    await panesTab.evaluate(
      `(() => {
        const inp = document.querySelector('#joinForm input[name="code"]');
        inp.value = ${JSON.stringify(roomCode)};
        document.querySelector('#joinForm button[type="submit"]').click();
      })()`,
      gameOrigin,
      slot2Origin,
    );

    await until(async () => {
      return panesTab.evaluate(
        `(() => {
          const btn = document.getElementById('startMatch');
          return btn && !btn.hidden;
        })()`,
        gameOrigin,
        slot1Origin,
      ).catch(() => false);
    }, "Start Match button visible for Slot 1");

    await panesTab.evaluate(`document.getElementById('startMatch').click()`, gameOrigin, slot1Origin);

    // Verify 64-square Chess board rendered for Slot 2 after match starts
    const squaresCount = await until(async () => {
      return panesTab.evaluate(
        `document.querySelectorAll('#board > *').length`,
        gameOrigin,
        slot2Origin,
      ).catch(() => 0);
    }, "Chess 64-square board visible for Slot 2", 15000);
    assert.equal(squaresCount, 64);

    console.log("PASS Multi-pane UI (2 player panes + nested Chess room create/join/board render)");
  } finally {
    await panesDev.stop();
  }
} finally {
  await chrome.close();
}
