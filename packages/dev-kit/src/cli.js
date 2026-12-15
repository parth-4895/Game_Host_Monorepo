#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { buildGame } from "./game/buildGame.js";
import { validateArtifact } from "./game/validateArtifact.js";
import { archiveArtifact } from "./game/archive.js";
import { verifyGithubSubmission } from "./game/verifyGithubSubmission.js";

const USAGE = `Usage:
  console-game dev [gameDir] [--port 4300] [--players 2] [--client-url URL] [--verbose]
  console-game bundle <gameDir> --out <newDirectory> [--tag v1.0.0] [--registration file.json] [--runtime]
  console-game validate <artifactDir> [--tag v1.0.0] [--registration file.json] [--runtime]
  console-game simulate <artifactDir> [--games 3] [--moves 100] [--seed 1] [--players N] [--scenario actions.json]
  console-game verify-submission <submission.json> --registration <file.json> --archive <bundle.zip> --actor-id <id>`;

try {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    help: { type: "boolean", short: "h", default: false },
    out: { type: "string" }, tag: { type: "string" }, registration: { type: "string" },
    archive: { type: "string" }, "actor-id": { type: "string" },
    port: { type: "string" }, players: { type: "string" }, "client-url": { type: "string" }, verbose: { type: "boolean", default: false },
    games: { type: "string" }, moves: { type: "string" }, seed: { type: "string" }, scenario: { type: "string" }, runtime: { type: "boolean", default: false },
  } });
  const [command, input = "."] = positionals;
  if (values.help || !command) {
    console.log(USAGE);
    process.exitCode = values.help ? 0 : 1;
  } else if (command === "dev") {
    if (positionals.length > 2) throw new Error("Usage: console-game dev [gameDir] [--port 4300] [--players 2] [--client-url http://127.0.0.1:5173] [--verbose]");
    const { startDevKit } = await import("./startDevKit.js");
    const kit = await startDevKit({ gameDir: input, port: values.port === undefined ? 4300 : Number(values.port), players: values.players === undefined ? undefined : Number(values.players), clientUrl: values["client-url"], verbose: values.verbose });
    console.log(`Developer kit: ${kit.url}\nServer changes rebuild automatically. A successful reload resets local memory. Ctrl+C stops all panes and servers.`);
    let closing = false;
    const shutdown = async () => { if (closing) return; closing = true; try { await kit.stop(); } catch (err) { console.error(err); process.exitCode = 1; } };
    process.once("SIGINT", shutdown); process.once("SIGTERM", shutdown);
  } else if (command === "simulate") {
    if (positionals.length > 2) throw new Error("Usage: console-game simulate <artifactDir> [--games 3] [--moves 100] [--seed 1] [--players N] [--scenario actions.json]");
    const { simulateGame } = await import("./game/simulateGame.js");
    const report = await simulateGame({ directory: path.resolve(input),
      games: values.games === undefined ? 3 : Number(values.games), maxMoves: values.moves === undefined ? 100 : Number(values.moves),
      seed: values.seed === undefined ? 1 : Number(values.seed), players: values.players === undefined ? undefined : Number(values.players),
      scenario: values.scenario ? JSON.parse(await fs.readFile(values.scenario, "utf8")) : null });
    console.log(JSON.stringify(report, null, 2));
  } else if (command === "verify-submission") {
    if (!values.registration || !values.archive || !values["actor-id"]) throw new Error("verify-submission requires --registration, --archive and --actor-id");
    const report = await verifyGithubSubmission({ submission: JSON.parse(await fs.readFile(input, "utf8")),
      registration: JSON.parse(await fs.readFile(values.registration, "utf8")), actorId: values["actor-id"], archive: values.archive });
    console.log(JSON.stringify(report, null, 2));
  } else {
    if (!["bundle", "validate"].includes(command) || positionals.length > 2) throw new Error(USAGE);
    const registration = values.registration ? JSON.parse(await fs.readFile(values.registration, "utf8")) : undefined;
    let directory = path.resolve(input);
    let report;
    if (command === "bundle") {
      if (!values.out) throw new Error("bundle requires --out <newDirectory>");
      const built = await buildGame({ gameDir: directory, outDir: values.out, registration, tag: values.tag, validate: true });
      directory = built.outDir;
      report = built.report;
    } else {
      report = await validateArtifact({ directory, registration, tag: values.tag });
    }
    if (values.runtime) {
      const { simulateGame } = await import("./game/simulateGame.js");
      report.runtime = await simulateGame({ directory, games: 1, validationOnly: true });
    }
    const archive = command === "bundle" ? await archiveArtifact(directory, report.files, `${directory}.zip`) : null;
    console.log(JSON.stringify({ ...report, archive }, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
