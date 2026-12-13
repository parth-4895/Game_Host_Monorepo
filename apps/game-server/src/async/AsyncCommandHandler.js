// async match commands from the api (async command stream gs:async, read by the game workers with
// StreamCommandConsumer): checks the payload and runs it on the AsyncMoveProcessor.
// The api sends the whole match with each command (it owns it, in postgres); userId is the
// logged-in player the api authenticated.
import { z } from "zod";
import { AppError, Errors } from "@game-portal/errors";

const json = z.unknown();
const id = z.string().min(1);

// the match as the api stores it (packages/data PostgresAsyncGameStateRepo)
const MatchSchema = z.object({
  matchId: id,
  gameId: id,
  gameVersion: z.string().nullable().optional(),
  releaseId: z.string().uuid().nullable().optional(),
  status: z.enum(["active", "completed"]),
  playerIds: z.array(id).min(1),
  resignedIds: z.array(id),
  winnerIds: z.array(id),
  currentTurnUserId: id.nullable(),
  state: json,
  version: z.number().int().nonnegative(),
  moveCount: z.number().int().nonnegative(),
  updatedAt: z.number().optional(), // epoch ms of the last change, for the turn clock
});

export const ASYNC_COMMANDS = {
  ASYNC_CREATE_MATCH: z.object({
    gameId: id,
    releaseId: z.string().uuid().optional(),
    playerIds: z.array(id).min(1).max(8),
    settings: z.record(z.string(), json).optional(),
  }),
  ASYNC_APPLY_MOVE: z.object({
    match: MatchSchema,
    move: json,
    expectedVersion: z.number().int().nonnegative(),
  }),
  ASYNC_RESIGN: z.object({ match: MatchSchema }),
  ASYNC_VIEW: z.object({ match: MatchSchema }),
  // sent by the api's turn sweep (userId "system"), with the api's clock
  ASYNC_TIMEOUT: z.object({ match: MatchSchema, now: z.number() }),
};

export class AsyncCommandHandler {
  constructor({ processor }) {
    this.handlers = {
      ASYNC_CREATE_MATCH: (userId, d) => processor.createMatch({ userId, ...d }),
      ASYNC_APPLY_MOVE: (userId, d) => processor.applyMove({ userId, ...d }),
      ASYNC_RESIGN: (userId, d) => processor.resign({ userId, ...d }),
      ASYNC_VIEW: (userId, d) => processor.view({ userId, ...d }),
      ASYNC_TIMEOUT: (_userId, d) => processor.timeout(d),
    };
  }

  // -> result data, throws AppError (its code goes back to the api)
  async run({ command, userId, payload }) {
    const schema = Object.hasOwn(ASYNC_COMMANDS, command) ? ASYNC_COMMANDS[command] : null;
    if (!schema) throw new AppError(Errors.COMMAND_UNSUPPORTED, { command });
    const parsed = schema.safeParse(payload ?? {});
    if (!parsed.success) {
      throw new AppError(Errors.COMMAND_INVALID_PAYLOAD, {
        command,
        issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      });
    }
    return this.handlers[command](userId, parsed.data);
  }
}
