import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { validateGithubSubmission, verifyGithubSubmission } from "../game/verifyGithubSubmission.js";
import { ARTIFACT_LIMITS } from "../game/validateArtifact.js";

const APPROVED_HOSTS = new Set([
  "github.com",
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
]);

function parseChangedEntries(raw) {
  const tokens = raw.split("\0");
  if (tokens.length && tokens.at(-1) === "") tokens.pop();
  if (tokens.length % 2 !== 0) throw new Error("Unexpected git diff output");
  const entries = [];
  for (let i = 0; i < tokens.length; i += 2) {
    entries.push({ status: tokens[i], file: tokens[i + 1] });
  }
  return entries;
}

export function listPullRequestChanges({ incomingDir, baseSha, headSha }) {
  if (![baseSha, headSha].every((sha) => /^[a-f0-9]{40}$/.test(sha ?? ""))) {
    throw new Error("PR base and head must be full commit SHAs");
  }
  const output = execFileSync(
    "git",
    ["-C", incomingDir, "diff", "--name-status", "--no-renames", "-z", `${baseSha}...${headSha}`],
    { encoding: "utf8" },
  );
  return parseChangedEntries(output);
}

export async function verifyPullRequest({
  incomingCheckout,
  baseSha,
  headSha,
  actorId,
  registrationsDir = path.resolve("registry/registrations"),
  fetchImpl = fetch,
} = {}) {
  // Run from the trusted BASE checkout. The incoming checkout is read only as data.
  const incoming = await fs.realpath(path.resolve(incomingCheckout));
  const changed = listPullRequestChanges({ incomingDir: incoming, baseSha, headSha });
  if (changed.length !== 1) {
    throw new Error("Submission PR must change exactly one file: a new JSON under submissions/<gameId>/");
  }
  const [{ status, file }] = changed;
  if (status !== "A") {
    throw new Error("Submission PR must only add a new version JSON (modifying or deleting existing files is forbidden)");
  }
  if (!/^submissions\/[a-f0-9-]{36}\/[^/]+\.json$/.test(file)) {
    throw new Error("Submit exactly one version JSON under submissions/<gameId>/");
  }
  const submissionPath = path.join(incoming, file);
  const st = await fs.lstat(submissionPath);
  if (!st.isFile() || st.isSymbolicLink() || st.size > 16384) throw new Error("Invalid submission file");
  const realSubmissionPath = await fs.realpath(submissionPath);
  const relativeSubmissionPath = path.relative(incoming, realSubmissionPath);
  if (!relativeSubmissionPath || relativeSubmissionPath === ".." || relativeSubmissionPath.startsWith(`..${path.sep}`) || path.isAbsolute(relativeSubmissionPath)) {
    throw new Error("Submission path escapes incoming checkout");
  }
  const submission = JSON.parse(await fs.readFile(realSubmissionPath, "utf8"));
  // Prevent the untrusted ID from becoming an arbitrary filesystem path.
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(submission.gameId)) {
    throw new Error("Invalid gameId");
  }
  if (file !== `submissions/${submission.gameId}/${submission.version}.json`) {
    throw new Error("Submission path must match the manifest identity and version");
  }
  const registration = JSON.parse(await fs.readFile(path.join(registrationsDir, `${submission.gameId}.json`), "utf8"));
  validateGithubSubmission(submission, registration, actorId);

  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "github-game-"));
  try {
    let url = new URL(submission.releaseUrl), response;
    for (let i = 0; i < 6; i++) {
      if (url.protocol !== "https:" || url.port || url.username || url.password || !APPROVED_HOSTS.has(url.hostname)) {
        throw new Error("Unapproved release redirect host");
      }
      response = await fetchImpl(url, { redirect: "manual", signal: AbortSignal.timeout(30000) });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get("location");
        if (!location) throw new Error("GitHub Release redirect missing Location header");
        url = new URL(location, url);
        continue;
      }
      break;
    }
    if (!response?.ok) throw new Error("GitHub Release download failed");
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > ARTIFACT_LIMITS.totalBytes + 1024 * 1024) throw new Error("Release archive too large");
      chunks.push(chunk);
    }
    const archive = path.join(temporary, "game-bundle.zip");
    await fs.writeFile(archive, Buffer.concat(chunks));
    return await verifyGithubSubmission({ submission, registration, actorId, archive });
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const report = await verifyPullRequest({
    incomingCheckout: process.env.INCOMING_CHECKOUT,
    baseSha: process.env.PR_BASE_SHA,
    headSha: process.env.PR_HEAD_SHA,
    actorId: process.env.PR_AUTHOR_ID,
  });
  await fs.writeFile("submission-review.json", JSON.stringify(report, null, 2));
  console.log(`Static validation passed for ${report.manifest.publicName}@${report.manifest.version}; review and runtime conformance remain required.`);
}
