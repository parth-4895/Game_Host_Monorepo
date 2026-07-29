import { z } from "zod";
export const manifestSchema = z
  .object({
    gameId: z.string().uuid("game id must be a valid uuid"),
    displayName: z.string().min(1).max(100),
    version: z.string().max(20),
    // think about the sdk version
    executionModel: z.enum([
      "sync_state",
      "sync_tick",
      "async",
      "singleplayer",
    ]),
    playerConfig: z
      .object({
        minPlayers: z.number().int().min(1),
        maxPlayers: z
          .number()
          .int()
          .max(8, "platform can only have 8 max players"),
      })
      .refine((data) => data.maxPlayers >= data.minPlayers, {
        message: "max players cannot be less than the min players required",
      }),
    // make the leaderboard schema
    leaderboardTypes: z.enum(["wins", "streak"]), // check whether there would be multiple types of leaderboard
    turnConfig: z
      .object({
        turnTimeOutSeconds: z.number().int().positive(),
        turnTimeOutAction: z.enum(["skip", "forefit", "afk_warning"]),
        afkWarningBeforeForeFit: z.number().int().positive().optional(),
      })
      .optional(),

    tickConfig: z
      .object({
        tickRateHz: z.number().int().positive().min(1).max(60),
        tickBudgetMs: z.number().int().positive(),
        cpuCost: z.number().int().positive(),
      })
      .optional(), // thinking of having the cpu cost in terms of numbers so that we can have more management regarding that

    asyncConfig: z
      .object({
        turnTimeoutHours: z.number().int().positive(),
        abandonmentAction: z.enum(["forfeit", "draw", "notify_only"]),
      })
      .optional(),
    // these would be updated after finalising the function we are going to provide in the shell
    capabilities: z.object({}),
    sandboxPermissions: z.object({}),
  })
  .superRefine((data, ctx) => {
    if (data.executionModel == "sync_state" && !data.turnConfig) {
      ctx.addIssue({
        code: "custom",
        message: "(manfiestschema) turn-config is required for the sync_state",
        path: ["turnConfig"],
      });
    }
    if (data.executionModel == "sync_tick" && !data.tickConfig) {
      ctx.addIssue({
        code: "custom",
        message: "(manfiestschema) tick-config is required for the sync_tick",
        path: ["tickConfig"],
      });
    }

    if (data.executionModel == "async" && !data.asyncConfig) {
      ctx.addIssue({
        code: "custom",
        message: "(manfiestschema) async-config is required for the async",
        path: ["asyncConfig"],
      });
    }
  });
