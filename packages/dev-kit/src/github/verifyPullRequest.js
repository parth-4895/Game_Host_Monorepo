import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { validateGithubSubmission, verifyGithubSubmission } from "../game/verifyGithubSubmission.js";
import { ARTIFACT_LIMITS } from "../game/validateArtifact.js";

// Run from the trusted BASE checkout. The incoming checkout is read only as data.
const incoming = path.resolve(process.env.INCOMING_CHECKOUT);
const changed = execFileSync("git", ["-C", incoming, "diff", "--name-only", "-z", process.env.PR_BASE_SHA, process.env.PR_HEAD_SHA, "--", "submissions/"], { encoding: "utf8" })
  .split("\0").filter(Boolean);
if (changed.length !== 1 || !/^submissions\/[a-f0-9-]{36}\/[^/]+\.json$/.test(changed[0])) throw new Error("Submit exactly one version JSON under submissions/<gameId>/");
const submissionPath = path.join(incoming, changed[0]);
const st = await fs.lstat(submissionPath);
if (!st.isFile() || st.isSymbolicLink() || st.size > 16384) throw new Error("Invalid submission file");
const submission = JSON.parse(await fs.readFile(submissionPath, "utf8"));
// Prevent the untrusted ID from becoming an arbitrary filesystem path.
if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(submission.gameId)) throw new Error("Invalid gameId");
if (changed[0] !== `submissions/${submission.gameId}/${submission.version}.json`) throw new Error("Submission path must match the manifest identity and version");
const registration = JSON.parse(await fs.readFile(path.resolve("registry/registrations", `${submission.gameId}.json`), "utf8"));
validateGithubSubmission(submission, registration, process.env.PR_AUTHOR_ID);

const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "github-game-"));
try {
  let url = new URL(submission.releaseUrl), response;
  for (let i = 0; i < 6; i++) {
    if (url.protocol !== "https:" || url.port || url.username || url.password || !["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"].includes(url.hostname))
      throw new Error("Unapproved release redirect host");
    response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(30000) });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      url = new URL(response.headers.get("location"), url); continue;
    }
    break;
  }
  if (!response?.ok) throw new Error("GitHub Release download failed");
  const chunks = []; let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > ARTIFACT_LIMITS.totalBytes + 1024 * 1024) throw new Error("Release archive too large");
    chunks.push(chunk);
  }
  const archive = path.join(temporary, "game-bundle.zip");
  await fs.writeFile(archive, Buffer.concat(chunks));
  const report = await verifyGithubSubmission({ submission, registration, actorId: process.env.PR_AUTHOR_ID, archive });
  await fs.writeFile("submission-review.json", JSON.stringify(report, null, 2));
  console.log(`Static validation passed for ${report.manifest.publicName}@${report.manifest.version}; review and runtime conformance remain required.`);
} finally { await fs.rm(temporary, { recursive: true, force: true }); }
