import { AppError, Errors, toAppError } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";

const log = getLogger("commands");

export async function executeCommand(commandHandler, cmd, { machineId } = {}) {
  try {
    const payload =
      typeof cmd.payload === "string" ? JSON.parse(cmd.payload ?? "{}") : (cmd.payload ?? {});
    const data = await commandHandler.run({
      command: cmd.command,
      userId: cmd.userId,
      roomId: cmd.roomId || null,
      payload,
    });
    log.debug({ requestId: cmd.requestId, command: cmd.command }, "command done");
    return { ok: true, data };
  } catch (err) {
    const error = toAppError(err, Errors.COMMAND_FAILED, { command: cmd.command });
    log.fail(
      error,
      "command failed",
      { requestId: cmd.requestId, command: cmd.command, userId: cmd.userId },
      error.status >= 500 ? "error" : "debug",
    );
    const reason = error.code === Errors.INVALID_ACTION.code ? error.details?.reason : undefined;
    return {
      ok: false,
      code: error.code,
      details: error.details,
      error: { code: error.code, ...(reason ? { reason } : {}) },
    };
  }
}
