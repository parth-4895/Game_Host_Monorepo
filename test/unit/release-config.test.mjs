import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createArtifactStorage } from "../../packages/data/releases/storageConfig.js";
import { LocalArtifactStorage } from "../../packages/data/releases/LocalArtifactStorage.js";
import { R2ArtifactStorage } from "../../packages/data/releases/R2ArtifactStorage.js";
import { releaseWorkerDeps } from "../../apps/game-server/src/plugins/releaseWorkerDeps.js";

test("the environment example does not make release services mandatory for a local worker", async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const template = await fs.readFile(path.join(root, "packages/config/.env.example"), "utf8");
  assert.match(template, /^RELEASE_API_URL=$/m);
  assert.match(template, /^ARTIFACT_STORAGE=$/m);
  assert.match(template, /^GAME_ASSETS_BASE_URL=$/m);

  assert.deepEqual(releaseWorkerDeps({ NODE_ENV: "development", RELEASE_API_URL: "", ARTIFACT_STORAGE: "" }), {});
  assert.throws(() => releaseWorkerDeps({ NODE_ENV: "production", RELEASE_API_URL: "", ARTIFACT_STORAGE: "" }),
    /Production workers require RELEASE_API_URL/);
});

test("blank storage selection resolves to local in development and R2 in production", () => {
  const local = createArtifactStorage({ NODE_ENV: "development", ARTIFACT_STORAGE: "", ARTIFACT_LOCAL_ROOT: ".artifacts" });
  assert.ok(local instanceof LocalArtifactStorage);

  const r2 = createArtifactStorage({ NODE_ENV: "production", ARTIFACT_STORAGE: "",
    R2_ACCOUNT_ID: "a".repeat(32), R2_ACCESS_KEY_ID: "test-key", R2_SECRET_ACCESS_KEY: "test-secret",
    R2_PUBLIC_BUCKET: "game-clients", R2_PRIVATE_BUCKET: "game-plugins",
    GAME_ASSETS_BASE_URL: "https://{gameId}.games.test" });
  assert.ok(r2 instanceof R2ArtifactStorage);
});
