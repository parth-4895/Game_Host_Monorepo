import { SDKErrorConfig } from "@parthgoyal123/console-sdk-shared";

export class ConsoleSDKError extends Error {
  /**
   * @param {object} options
   * @param {string} options.code     - A value from SDKErrorCode
   * @param {string} options.message  - Human-readable description
   * @param {unknown} [options.cause] - Original error or server payload, for debugging
   */
  constructor({ code, message, cause }) {
    super(message);

    const config = SDKErrorConfig[code];

    this.name      = "ConsoleSDKError";
    this.code      = code;
    this.cause     = cause ?? null;
    this.category  = config?.category  ?? "APPLICATION";
    this.retryable = config?.retryable ?? false;
  }
}