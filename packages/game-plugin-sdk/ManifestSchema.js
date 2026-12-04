// The public format and the server catalog use this same schema.
import { z } from "zod";
import semver from "semver";

export const MANIFEST_VERSION = 1;
export const PLUGIN_SDK_VERSION = "1.0.0";
export const THIRD_PARTY_MODELS = Object.freeze(["sync_state", "async", "singleplayer"]);
export const compareGameVersions = semver.compare;

export const manifestSchema = z.object({
  manifestVersion: z.literal(MANIFEST_VERSION),
  gameId: z.string().uuid("gameId must be a valid UUID"),
  publicName: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*$/).max(120),
  displayName: z.string().min(1).max(100),
  version: z.string().max(100).refine(v => /^\d/.test(v) && v === v.trim() && semver.valid(v) !== null, "version must be canonical SemVer"),
  sdkVersion: z.string().max(100).refine(v => semver.validRange(v) !== null, "sdkVersion must be a SemVer range")
    .refine(v => semver.validRange(v) !== null && semver.satisfies(PLUGIN_SDK_VERSION, v), `sdkVersion must support ${PLUGIN_SDK_VERSION}`),
  executionModel: z.enum(["sync_state", "sync_tick", "async", "singleplayer"]),
  playerConfig: z.object({
    minPlayers: z.number().int().min(1).max(8),
    maxPlayers: z.number().int().min(1).max(8),
  }).strict().refine(c => c.maxPlayers >= c.minPlayers, "maxPlayers cannot be less than minPlayers"),
  leaderboardTypes: z.array(z.enum(["score", "wins", "time", "streak"])).nonempty()
    .refine(v => new Set(v).size === v.length, "leaderboardTypes must be unique"),
  turnConfig: z.object({
    turnTimeoutSeconds: z.number().int().positive().max(86400),
    turnTimeoutAction: z.enum(["skip", "forfeit", "afk_warning"]),
    afkWarningsBeforeForfeit: z.number().int().positive().optional(),
    timerVisible: z.boolean().default(true),
  }).strict().optional(),
  tickConfig: z.object({
    tickRateHz: z.number().int().min(1).max(60),
    tickBudgetMs: z.number().int().positive(),
    cpuCost: z.number().int().positive(),
  }).strict().optional(),
  asyncConfig: z.object({
    turnTimeoutHours: z.number().int().positive(),
    abandonmentAction: z.enum(["forfeit", "draw", "notify_only"]),
  }).strict().optional(),
  capabilities: z.object({
    rendersOwnLobby: z.boolean().default(false),
    handlesDisconnectUI: z.boolean().default(false),
  }).strict().default({}),
  sandboxPermissions: z.object({
    allowForms: z.boolean().default(false),
    allowPopups: z.boolean().default(false),
    allowSameOrigin: z.boolean().default(true),
  }).strict().default({}),
}).strict().superRefine((data, ctx) => {
  for (const [key, model] of [["turnConfig", "sync_state"], ["tickConfig", "sync_tick"], ["asyncConfig", "async"]]) {
    if ((data.executionModel === model) !== (data[key] !== undefined)) {
      ctx.addIssue({ code: "custom", path: [key], message: `${key} is required only for ${model}` });
    }
  }
  if (data.executionModel === "singleplayer") {
    if (data.playerConfig.minPlayers !== 1 || data.playerConfig.maxPlayers !== 1)
      ctx.addIssue({ code: "custom", path: ["playerConfig"], message: "singleplayer requires exactly one player" });
    if (data.leaderboardTypes.some(t => !["score", "time"].includes(t)))
      ctx.addIssue({ code: "custom", path: ["leaderboardTypes"], message: "singleplayer supports score and time leaderboards" });
  }
});

// Ownership must be checked against platform-owned registration, never GitHub-derived IDs.
export function validateSubmissionManifest(raw, registration) {
  const manifest = manifestSchema.parse(raw);
  if (!THIRD_PARTY_MODELS.includes(manifest.executionModel)) throw new Error("Third-party sync_tick submissions are deferred");
  if (registration && (manifest.gameId !== registration.gameId || manifest.publicName !== registration.publicName))
    throw new Error("Manifest identity does not match the registered game");
  return manifest;
}
