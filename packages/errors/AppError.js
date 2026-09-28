import { ERRORS_BY_CODE, Errors } from "./errorCatalog.js";

// the only error type thrown by our code: its message is just the code,
// the explanation lives in errorCatalog.js
export class AppError extends Error {
  // entry: Errors.X (or a code string), details: context for the logs (roomId, userId, ...)
  constructor(entry, details = {}, cause) {
    const def = typeof entry === "string" ? ERRORS_BY_CODE[entry] : ERRORS_BY_CODE[entry?.code];
    const resolved = def ?? ERRORS_BY_CODE[Errors.INTERNAL_ERROR.code];
    super(resolved.code, cause ? { cause } : undefined);
    this.name = "AppError";
    this.code = resolved.code;
    this.details = details;
    // not enumerable: never serialized into client messages, the logger adds them in debug
    Object.defineProperty(this, "key", { value: resolved.key, enumerable: false });
    Object.defineProperty(this, "status", { value: resolved.status, enumerable: false });
    Object.defineProperty(this, "retryable", { value: resolved.retryable, enumerable: false });
  }

  // what a client may see
  toClient() {
    return { code: this.code };
  }
}

export function isAppError(err) {
  return err?.name === "AppError" && typeof err.code === "string";
}

// anything thrown -> AppError (a plain Error becomes `fallback`, the original kept as cause)
export function toAppError(err, fallback = Errors.INTERNAL_ERROR, details = {}) {
  if (isAppError(err)) return err;
  return new AppError(fallback, { ...details, original: err?.message ?? String(err) }, err);
}

// code -> catalog entry (or undefined)
export function describeError(code) {
  return ERRORS_BY_CODE[code];
}

// http status of a code, 500 for unknown codes
export function statusOf(code) {
  return ERRORS_BY_CODE[code]?.status ?? 500;
}
