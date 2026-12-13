// Validates chess's manifest.json against the SDK ManifestSchema.
// Run: node --test packages/game-plugin-sdk/test/manifest.test.mjs
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { manifestSchema } from "../ManifestSchema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHESS_MANIFEST = path.resolve(
  __dirname,
  "../../../apps/chess/backend/1.0.0/manifest.json",
);

describe("ManifestSchema", () => {
  it("accepts chess manifest.json", () => {
    const raw = JSON.parse(fs.readFileSync(CHESS_MANIFEST, "utf-8"));
    const result = manifestSchema.safeParse(raw);
    assert.equal(result.success, true, `Validation failed: ${JSON.stringify(result.error?.issues, null, 2)}`);
  });

  it("rejects missing gameId", () => {
    const raw = JSON.parse(fs.readFileSync(CHESS_MANIFEST, "utf-8"));
    delete raw.gameId;
    const result = manifestSchema.safeParse(raw);
    assert.equal(result.success, false);
    assert.ok(result.error.issues.some((i) => i.path.includes("gameId")));
  });

  it("rejects maxPlayers > 8", () => {
    const raw = JSON.parse(fs.readFileSync(CHESS_MANIFEST, "utf-8"));
    raw.playerConfig.maxPlayers = 10;
    const result = manifestSchema.safeParse(raw);
    assert.equal(result.success, false);
    assert.ok(result.error.issues.some((i) => i.path.includes("maxPlayers")));
  });

  it("rejects maxPlayers < minPlayers", () => {
    const raw = JSON.parse(fs.readFileSync(CHESS_MANIFEST, "utf-8"));
    raw.playerConfig.maxPlayers = 0;
    const result = manifestSchema.safeParse(raw);
    assert.equal(result.success, false);
  });

  it("requires turnConfig for sync_state", () => {
    const raw = JSON.parse(fs.readFileSync(CHESS_MANIFEST, "utf-8"));
    delete raw.turnConfig;
    const result = manifestSchema.safeParse(raw);
    assert.equal(result.success, false);
    assert.ok(result.error.issues.some((i) => i.path.includes("turnConfig")));
  });

  it("requires tickConfig for sync_tick", () => {
    const manifest = {
      gameId: "39c5c0ad-5c98-4626-9270-4fb44c0eec33",
      displayName: "Test Tick Game",
      version: "1.0.0",
      manifestVersion: 1, sdkVersion: "^1.0.0", publicName: "platform/test-game",
      executionModel: "sync_tick",
      playerConfig: { minPlayers: 1, maxPlayers: 4 },
      leaderboardTypes: ["score"],
      capabilities: {},
      sandboxPermissions: {},
      // deliberately omitting tickConfig
    };
    const result = manifestSchema.safeParse(manifest);
    assert.equal(result.success, false);
    assert.ok(result.error.issues.some((i) => i.path.includes("tickConfig")));
  });

  it("requires asyncConfig for async", () => {
    const manifest = {
      gameId: "39c5c0ad-5c98-4626-9270-4fb44c0eec33",
      displayName: "Test Async Game",
      version: "1.0.0",
      manifestVersion: 1, sdkVersion: "^1.0.0", publicName: "platform/test-game",
      executionModel: "async",
      playerConfig: { minPlayers: 2, maxPlayers: 2 },
      leaderboardTypes: ["wins"],
      capabilities: {},
      sandboxPermissions: {},
      // deliberately omitting asyncConfig
    };
    const result = manifestSchema.safeParse(manifest);
    assert.equal(result.success, false);
    assert.ok(result.error.issues.some((i) => i.path.includes("asyncConfig")));
  });

  it("rejects invalid executionModel", () => {
    const raw = JSON.parse(fs.readFileSync(CHESS_MANIFEST, "utf-8"));
    raw.executionModel = "peer_to_peer";
    const result = manifestSchema.safeParse(raw);
    assert.equal(result.success, false);
  });

  it("rejects empty leaderboardTypes", () => {
    const raw = JSON.parse(fs.readFileSync(CHESS_MANIFEST, "utf-8"));
    raw.leaderboardTypes = [];
    const result = manifestSchema.safeParse(raw);
    assert.equal(result.success, false);
  });
});
