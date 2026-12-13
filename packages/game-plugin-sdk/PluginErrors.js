// the platform checks error.name (not instanceof) because a game may bundle its own copy of the sdk
export class InvalidActionError extends Error {
  constructor(reason, actionId) {
    super(reason);
    this.name = "InvalidActionError";
    this.actionId = actionId;
    // platform catches this and sends the SEND_ACTION response with accepted: false
  }
}

export class TickBudgetError extends Error {
  constructor(tickDurationMs, budgetMs) {
    super(`Tick took ${tickDurationMs}ms, budget was ${budgetMs}ms`);
    this.name = "TickBudgetError";
    // thrown by the platform tick runner, not by the plugin - for logging only
  }
}
