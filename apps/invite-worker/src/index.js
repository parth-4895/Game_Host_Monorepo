// apps/invite-worker/src/index.js
// Applies accepted invites (friendships, circle memberships) and expires old invites.
// Several workers can run: each batch holds its rows' locks (SKIP LOCKED), see
// PostgresInviteRepo.processPendingAcceptances.
import Redis from 'ioredis';
import { env } from '@game-portal/config';
import { createPool, PostgresInviteRepo, PostgresFriendGraphRepo, PostgresCircleRepo } from '@game-portal/data';
import { createAcceptanceHandler } from './acceptanceHandler.js';

const BATCH_SIZE = 50;
const IDLE_POLL_MS = 1000; // nothing pending: look again after this
const ERROR_BACKOFF_MS = 2000;
const EXPIRE_EVERY_MS = 60_000;

const pool = createPool(env.DATABASE_URL);
// the friend / circle repos keep redis caches in sync with their writes
const redis = new Redis(env.REDIS_URL);
redis.on('error', (err) => console.error('[invite-worker] redis error:', err.message));

const inviteRepo = new PostgresInviteRepo(pool);
const handleAcceptance = createAcceptanceHandler({
  friendGraphRepo: new PostgresFriendGraphRepo(pool, redis),
  circleRepo: new PostgresCircleRepo(pool, redis),
});

let running = true;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function loop() {
  console.log('[invite-worker] running');
  let lastExpire = 0;
  while (running) {
    try {
      if (Date.now() - lastExpire >= EXPIRE_EVERY_MS) {
        lastExpire = Date.now();
        const expired = await inviteRepo.expireOldInvites();
        if (expired) console.log(`[invite-worker] expired ${expired} invite(s)`);
      }
      const { processed, failed } = await inviteRepo.processPendingAcceptances(BATCH_SIZE, handleAcceptance);
      if (processed || failed) console.log(`[invite-worker] processed ${processed}, failed ${failed}`);
      if (processed + failed < BATCH_SIZE) await sleep(IDLE_POLL_MS);
    } catch (error) {
      // the batch was rolled back and is retried
      console.error('[invite-worker] batch failed, retrying:', error.message);
      await sleep(ERROR_BACKOFF_MS);
    }
  }
}

const done = loop();

async function shutdown(signal) {
  console.log(`[invite-worker] ${signal}, finishing the current batch`);
  running = false;
  await done;
  await Promise.allSettled([pool.end(), redis.quit()]);
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
