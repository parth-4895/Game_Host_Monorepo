// Browser-side plumbing shared by apps/shell (realtime games) and
// apps/shell-async (turn-by-turn games): which iframes we launched, the
// postMessage router in front of them, and the REST helpers command
// handlers use to reach the backend.
export * from './frameRegistry.js';
export * from './messageRouter.js';
export * from './frameMessaging.js';
export * from './httpClient.js';
export * from './restCommand.js';
export * from './versionMatrix.js';
export * from './releaseBinding.js';
