import pg from 'pg';

export function createPool(connectionString = '') {
  const wantsSsl =
    /^(1|true|require)$/i.test(process.env.DATABASE_SSL ?? '') ||
    /[?&]sslmode=(require|verify-ca|verify-full)/i.test(connectionString) ||
    /supabase\.(co|com)/i.test(connectionString);

  const pool = new pg.Pool({
    connectionString,
    max: 10,                       // max simultaneous connections in the pool
    idleTimeoutMillis: 30000,      // close an idle connection after 30s
    connectionTimeoutMillis: 5000, // fail fast if a connection can't be acquired in 5s
    ...(wantsSsl ? { ssl: { rejectUnauthorized: false } } : {}),
  });

  // Without this, an error on an IDLE connection (network blip, DB restart)
  // becomes an unhandled 'error' event and crashes the whole process.
  pool.on('error', (err) => {
    console.error('Unexpected error on idle Postgres client', err);
  });

  return pool;
}