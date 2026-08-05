import pg from 'pg';
//TODO HAVE TO REVIEW THIS ACCORDING TO OUR NEEDS
export function createPool(connectionString) {
  const pool = new pg.Pool({
    connectionString,
    max: 10,                       // max simultaneous connections in the pool
    idleTimeoutMillis: 30000,      // close an idle connection after 30s
    connectionTimeoutMillis: 5000, // fail fast if a connection can't be acquired in 5s
    ssl: { rejectUnauthorized: false }, // Supabase requires SSL; see note below
  });

  // Without this, an error on an IDLE connection (network blip, DB restart)
  // becomes an unhandled 'error' event and crashes the whole process.
  pool.on('error', (err) => {
    console.error('Unexpected error on idle Postgres client', err);
  });

  return pool;
}