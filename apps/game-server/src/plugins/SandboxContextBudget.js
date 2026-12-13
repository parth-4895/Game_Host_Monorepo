import { AppError, Errors } from "@game-portal/errors";

// Docker's worker memory budget is 512 MiB; four isolates at a 16 MiB V8 guideline
// leave room for the host process and for the native isolate limit's documented overhead.
export const DEFAULT_MAX_SANDBOX_CONTEXTS = 4;

export class SandboxContextBudget {
  #active = 0;

  constructor(maxContexts = DEFAULT_MAX_SANDBOX_CONTEXTS) {
    if (!Number.isSafeInteger(maxContexts) || maxContexts < 1 || maxContexts > DEFAULT_MAX_SANDBOX_CONTEXTS) {
      throw new RangeError(`max sandbox contexts must be an integer from 1 to ${DEFAULT_MAX_SANDBOX_CONTEXTS}`);
    }
    this.maxContexts = maxContexts;
  }

  acquire() {
    if (this.#active >= this.maxContexts) {
      throw new AppError(Errors.SANDBOX_CAPACITY_REACHED, { active: this.#active, maxContexts: this.maxContexts });
    }
    this.#active++;
    let released = false;
    return () => {
      if (released) return false;
      released = true;
      this.#active--;
      return true;
    };
  }

  snapshot() { return { active: this.#active, maxContexts: this.maxContexts }; }
}
