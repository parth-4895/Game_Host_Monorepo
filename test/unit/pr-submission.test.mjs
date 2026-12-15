import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { buildGame } from "../../packages/dev-kit/src/game/buildGame.js";
import { validateArtifact } from "../../packages/dev-kit/src/game/validateArtifact.js";
import { archiveArtifact } from "../../packages/dev-kit/src/game/archive.js";
import { validateGithubSubmission } from "../../packages/dev-kit/src/game/verifyGithubSubmission.js";
import { verifyPullRequest } from "../../packages/dev-kit/src/github/verifyPullRequest.js";

const chess = JSON.parse(await fs.readFile(new URL("../../games/chess-classic/manifest.json", import.meta.url), "utf8"));

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

async function buildSoloArchive(temp) {
  const source = path.join(temp, "source");
  const out = path.join(temp, "bundle");
  await fs.mkdir(path.join(source, "client"), { recursive: true });
  const { turnConfig, ...base } = chess;
  const manifest = { ...base, executionModel: "singleplayer", playerConfig: { minPlayers: 1, maxPlayers: 1 }, leaderboardTypes: ["score"] };
  await fs.writeFile(path.join(source, "manifest.json"), JSON.stringify(manifest));
  await fs.writeFile(path.join(source, "client/index.html"), "<html><body>Solo</body></html>");
  await fs.writeFile(path.join(source, "vite.config.js"), "export default {};");
  await buildGame({ gameDir: source, outDir: out });
  const report = await validateArtifact({ directory: out });
  const archive = path.join(temp, "game-bundle.zip");
  const { sha256 } = await archiveArtifact(out, report.files, archive);
  const zipBytes = await fs.readFile(archive);
  return { manifest, sha256, zipBytes };
}

async function initRepo(dir) {
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.name", "Test Bot");
  git(dir, "config", "user.email", "bot@example.com");
  await fs.writeFile(path.join(dir, "README.md"), "# base\n");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "base");
  return git(dir, "rev-parse", "HEAD");
}

test("verifyPullRequest uses merge-base diff and rejects extra files, mutations, deletions, and bad redirects", async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "pr-verify-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const { manifest, sha256, zipBytes } = await buildSoloArchive(temp);
  const registration = {
    gameId: manifest.gameId,
    publicName: manifest.publicName,
    repository: "developer/solo",
    allowedSubmitterIds: ["123456"],
  };
  const registrationsDir = path.join(temp, "registrations");
  await fs.mkdir(registrationsDir, { recursive: true });
  await fs.writeFile(path.join(registrationsDir, `${manifest.gameId}.json`), JSON.stringify(registration));

  const submission = {
    gameId: manifest.gameId,
    publicName: manifest.publicName,
    version: manifest.version,
    releaseUrl: `https://github.com/${registration.repository}/releases/download/v${manifest.version}/game-bundle.zip`,
    sha256,
  };
  const relSubPath = `submissions/${manifest.gameId}/${manifest.version}.json`;

  // 1. Valid PR that branched BEFORE main received another commit (including another submission).
  const repo = path.join(temp, "repo");
  await fs.mkdir(repo, { recursive: true });
  await initRepo(repo);

  git(repo, "checkout", "-b", "submit-pr");
  await fs.mkdir(path.dirname(path.join(repo, relSubPath)), { recursive: true });
  await fs.writeFile(path.join(repo, relSubPath), JSON.stringify(submission, null, 2));
  git(repo, "add", ".");
  git(repo, "commit", "-m", "submit 1.0.0");
  const validHead = git(repo, "rev-parse", "HEAD");

  // Advance main with another game's submission after the PR branched off.
  git(repo, "checkout", "main");
  const otherPath = "submissions/11111111-1111-4111-8111-111111111111/1.0.0.json";
  await fs.mkdir(path.dirname(path.join(repo, otherPath)), { recursive: true });
  await fs.writeFile(path.join(repo, otherPath), "{}");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "unrelated main commit");
  const advancedBase = git(repo, "rev-parse", "HEAD");

  // Check out head to match the workflow's incoming checkout state.
  git(repo, "checkout", validHead);

  const mockFetch = async (url) => {
    if (url.hostname === "github.com") {
      return new Response(null, {
        status: 302,
        headers: { location: "https://release-assets.githubusercontent.com/bundle.zip" },
      });
    }
    return new Response(zipBytes, { status: 200 });
  };

  const report = await verifyPullRequest({
    incomingCheckout: repo,
    baseSha: advancedBase,
    headSha: validHead,
    actorId: "123456",
    registrationsDir,
    fetchImpl: mockFetch,
  });
  assert.equal(report.manifest.gameId, manifest.gameId);
  assert.equal(report.sha256, sha256);

  // A committed file reached through a replaced parent symlink must not escape the checkout.
  if (process.platform !== "win32") {
    const submissionParent = path.join(repo, "submissions", manifest.gameId);
    const movedParent = path.join(repo, "submissions", `${manifest.gameId}-saved`);
    const outsideParent = path.join(temp, "outside-submissions");
    await fs.mkdir(outsideParent, { recursive: true });
    await fs.rename(submissionParent, movedParent);
    await fs.copyFile(path.join(movedParent, `${manifest.version}.json`), path.join(outsideParent, `${manifest.version}.json`));
    try {
      await fs.symlink(outsideParent, submissionParent, "dir");
      await assert.rejects(
        verifyPullRequest({
          incomingCheckout: repo,
          baseSha: advancedBase,
          headSha: validHead,
          actorId: "123456",
          registrationsDir,
          fetchImpl: mockFetch,
        }),
        /escapes incoming checkout/,
      );
    } finally {
      await fs.rm(submissionParent, { recursive: true, force: true });
      await fs.rename(movedParent, submissionParent);
    }
  }

  // 2. Reject redirect missing Location header.
  await assert.rejects(
    verifyPullRequest({
      incomingCheckout: repo,
      baseSha: advancedBase,
      headSha: validHead,
      actorId: "123456",
      registrationsDir,
      fetchImpl: async () => new Response(null, { status: 302 }),
    }),
    /Location/,
  );

  // 3. Reject redirect to unapproved host.
  await assert.rejects(
    verifyPullRequest({
      incomingCheckout: repo,
      baseSha: advancedBase,
      headSha: validHead,
      actorId: "123456",
      registrationsDir,
      fetchImpl: async () => new Response(null, { status: 302, headers: { location: "https://evil.example/bundle.zip" } }),
    }),
    /Unapproved/,
  );

  // 4. Reject PR that ALSO edits a file outside submissions/ (e.g. README.md or workflow).
  git(repo, "checkout", "-b", "sneaky-pr", validHead);
  await fs.writeFile(path.join(repo, "README.md"), "# tampered\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-m", "sneaky edit");
  const sneakyHead = git(repo, "rev-parse", "HEAD");
  await assert.rejects(
    verifyPullRequest({
      incomingCheckout: repo,
      baseSha: advancedBase,
      headSha: sneakyHead,
      actorId: "123456",
      registrationsDir,
      fetchImpl: mockFetch,
    }),
    /exactly one file/,
  );

  // 5. Reject PR that modifies an already-merged submission JSON.
  git(repo, "checkout", "main");
  await fs.mkdir(path.dirname(path.join(repo, relSubPath)), { recursive: true });
  await fs.writeFile(path.join(repo, relSubPath), JSON.stringify(submission, null, 2));
  git(repo, "add", relSubPath);
  git(repo, "commit", "-m", "merge 1.0.0");
  const mergedBase = git(repo, "rev-parse", "HEAD");

  git(repo, "checkout", "-b", "mutate-pr");
  await fs.writeFile(path.join(repo, relSubPath), JSON.stringify({ ...submission, sha256: "a".repeat(64) }, null, 2));
  git(repo, "add", relSubPath);
  git(repo, "commit", "-m", "overwrite existing submission");
  const mutateHead = git(repo, "rev-parse", "HEAD");
  await assert.rejects(
    verifyPullRequest({
      incomingCheckout: repo,
      baseSha: mergedBase,
      headSha: mutateHead,
      actorId: "123456",
      registrationsDir,
      fetchImpl: mockFetch,
    }),
    /only add a new version/,
  );

  // Deleting an already-added submission is also forbidden.
  git(repo, "checkout", "-b", "delete-pr", mergedBase);
  git(repo, "rm", relSubPath);
  git(repo, "commit", "-m", "delete existing submission");
  const deleteHead = git(repo, "rev-parse", "HEAD");
  await assert.rejects(
    verifyPullRequest({
      incomingCheckout: repo,
      baseSha: mergedBase,
      headSha: deleteHead,
      actorId: "123456",
      registrationsDir,
      fetchImpl: mockFetch,
    }),
    /only add a new version/,
  );

  // 6. Reject non-array allowedSubmitterIds and non-numeric actorId.
  assert.throws(
    () => validateGithubSubmission(submission, { ...registration, allowedSubmitterIds: "123456" }, "123"),
    /authorized/,
  );
  assert.throws(
    () => validateGithubSubmission(submission, registration, ""),
    /authorized/,
  );
});
