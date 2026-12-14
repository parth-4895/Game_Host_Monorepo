import { SDKErrorCode, sdkError } from "@parthgoyal123/console-sdk-shared";
import { replyToFrame } from "./frameMessaging.js";

/**
 * Turn a failed backend call into an SDK error.
 *
 * Order: no response → SHELL_TIMEOUT; 401 → SESSION_EXPIRED; a `code` in the
 * body that is already an SDK code → that; a status the command mapped
 * (e.g. 404 → MATCH_NOT_FOUND) → that; anything else → SERVER_ERROR.
 *
 * @param {unknown} err
 * @param {Record<number, string>} [statusCodes]
 */
export function errorFromHttp(err, statusCodes = {}) {
  const response = err?.response;
  if (!response) {
    return sdkError(SDKErrorCode.SHELL_TIMEOUT, err?.message ?? "Network error");
  }

  const body = response.data ?? {};
  const message = body.error ?? body.message ?? `Request failed with status ${response.status}`;

  if (response.status === 401) return sdkError(SDKErrorCode.SESSION_EXPIRED, message);
  if (body.code && SDKErrorCode[body.code]) return sdkError(body.code, message);
  if (statusCodes[response.status]) return sdkError(statusCodes[response.status], message);
  return sdkError(SDKErrorCode.SERVER_ERROR, message);
}

/**
 * The one shape every REST-backed command handler follows:
 *   call the backend → map the body to the SDK response → validate → reply.
 * Any failure is replied as an error, so the game's promise never hangs
 * until its timeout.
 *
 * @param {object} p
 * @param {string} p.frameId
 * @param {string} p.cmd
 * @param {string} p.nonce
 * @param {import('zod').ZodTypeAny} [p.schema]        response schema for cmd
 * @param {() => Promise<{ data: unknown }>} p.request  the axios call
 * @param {(body: unknown) => unknown} [p.toResponse]  backend body → SDK shape
 * @param {Record<number, string>} [p.statusCodes]    HTTP status → SDK error code
 * @returns {Promise<unknown|null>} the validated response, or null on failure
 */
export async function runRestCommand({ frameId, cmd, nonce, schema, request, toResponse = (b) => b, statusCodes }) {
  let body;
  try {
    ({ data: body } = await request());
  } catch (err) {
    replyToFrame(frameId, { cmd, nonce, error: errorFromHttp(err, statusCodes) });
    return null;
  }

  const shaped = toResponse(body);
  const result = schema ? schema.safeParse(shaped) : { success: true, data: shaped };
  if (!result.success) {
    console.error(`[${cmd}] backend response doesn't match the SDK schema:`, result.error.issues);
    replyToFrame(frameId, {
      cmd,
      nonce,
      error: sdkError(SDKErrorCode.INVALID_SCHEMA, "Unexpected server response shape"),
    });
    return null;
  }

  replyToFrame(frameId, { cmd, nonce, data: result.data });
  return result.data;
}

/** Reply to a command the platform doesn't support yet. */
export function replyNotImplemented(frameId, cmd, nonce) {
  replyToFrame(frameId, {
    cmd,
    nonce,
    error: sdkError(SDKErrorCode.NOT_IMPLEMENTED, `${cmd} is not available yet`),
  });
}
