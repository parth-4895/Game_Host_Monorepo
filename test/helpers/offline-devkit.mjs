// Acceptance mode: no production .env and deliberately unavailable external services.
process.env.CONFIG_ENV_FILE='none';
process.env.DATABASE_URL='postgresql://unavailable:unavailable@127.0.0.1:1/unavailable';
process.env.REDIS_URL='redis://127.0.0.1:1';
process.env.BUS_REDIS_URL=process.env.REDIS_URL;
process.env.SUPABASE_URL='http://127.0.0.1:1';
process.env.SUPABASE_PUBLISHABLE_KEY='offline-only';
process.env.SUPABASE_SECRET_KEY='offline-only';
process.env.LOG_LEVEL='silent';
