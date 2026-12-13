import { env } from '@game-portal/config';
import { runStreamWorker } from '@game-portal/data';
import { bootstrap } from './bootstrap.js';

runStreamWorker('analytics-worker', () =>
  bootstrap({ DATABASE_URL: env.DATABASE_URL, REDIS_URL: env.REDIS_URL }),
);
