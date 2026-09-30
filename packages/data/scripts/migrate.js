// packages/data/scripts/migrate.js
//
// Minimal forward-only migration runner.
//   pnpm --filter @game-portal/data migrate            apply pending migrations
//   pnpm --filter @game-portal/data migrate --status   list applied / pending
//
// Files in ../migrations must be named NNN_description.sql. The numeric prefix
// is the version; versions must be unique and are applied in numeric order.
// Each file runs in its own transaction and is recorded in schema_version.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { env } from '@game-portal/config';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(__dirname, '..', 'migrations');
const FILE_RE = /^(\d+)_[\w-]+\.sql$/;

// Arbitrary constant key for pg_advisory_lock so two runners can't interleave.
const LOCK_KEY = 482_133_907;

function loadMigrations() {
  const files = fs.readdirSync(MIGRATIONS_DIR).filter(f => f.endsWith('.sql'));
  const migrations = [];
  const seen = new Map();

  for (const file of files) {
    const match = FILE_RE.exec(file);
    if (!match) {
      throw new Error(`Bad migration filename "${file}" — expected NNN_description.sql`);
    }
    const version = Number(match[1]);
    if (seen.has(version)) {
      throw new Error(`Duplicate migration version ${version}: "${seen.get(version)}" and "${file}"`);
    }
    seen.set(version, file);
    migrations.push({ version, file });
  }

  return migrations.sort((a, b) => a.version - b.version);
}

function createPool(connectionString) {
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set (see packages/config/.env)');
  }
  // Hosted Supabase needs SSL; a local Postgres / `supabase start` usually doesn't.
  const { hostname } = new URL(connectionString);
  const isLocal = ['localhost', '127.0.0.1', '::1'].includes(hostname);
  return new pg.Pool({
    connectionString,
    ssl: isLocal ? false : { rejectUnauthorized: false },
  });
}

async function migrate({ statusOnly }) {
  const migrations = loadMigrations();
  const pool = createPool(env.DATABASE_URL);
  const client = await pool.connect();

  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_version (
        version    INTEGER PRIMARY KEY,
        name       TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    const { rows } = await client.query('SELECT version, name FROM schema_version ORDER BY version');
    const applied = new Map(rows.map(r => [r.version, r.name]));
    const pending = migrations.filter(m => !applied.has(m.version));

    if (statusOnly) {
      for (const m of migrations) {
        console.log(`${applied.has(m.version) ? '[applied]' : '[pending]'} ${m.file}`);
      }
      for (const [version, name] of applied) {
        if (!migrations.some(m => m.version === version)) {
          console.log(`[applied, file missing] ${version}: ${name}`);
        }
      }
      return 0;
    }

    for (const { version, file } of pending) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      console.log(`Applying ${file} ...`);

      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_version (version, name) VALUES ($1, $2)',
          [version, file],
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        console.error(`Migration ${file} failed and was rolled back: ${err.message}`);
        return 1;
      }
    }

    console.log(`Applied ${pending.length} migration(s).`);
    return 0;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    client.release();
    await pool.end();
  }
}

migrate({ statusOnly: process.argv.includes('--status') })
  .then(code => { process.exitCode = code; })
  .catch(err => {
    console.error(err.message);
    process.exitCode = 1;
  });
