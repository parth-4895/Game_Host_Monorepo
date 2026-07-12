const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });

const MIGRATIONS_DIR = path.join(__dirname, '..', 'migrations');
const pool = new Pool(); // uses DATABASE_URL from env or PG* vars

async function migrate() {
  const client = await pool.connect();
  try {
    // Ensure schema_version table exists
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_version (
        version   INTEGER PRIMARY KEY,
        name      TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    // Get applied versions
    const { rows: applied } = await client.query(
      'SELECT version FROM schema_version ORDER BY version'
    );
    const appliedVersions = new Set(applied.map(r => r.version));

    // Read migration files and sort by version number
    const files = fs.readdirSync(MIGRATIONS_DIR)
      .filter(f => f.endsWith('.sql'))
      .sort();

    let appliedCount = 0;
    for (const file of files) {
      const version = parseInt(file.split('_')[0], 10);
      if (appliedVersions.has(version)) continue;

      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      console.log(`Applying migration ${version}: ${file}`);

      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_version (version, name) VALUES ($1, $2)',
          [version, file]
        );
        await client.query('COMMIT');
        appliedCount++;
      } catch (err) {
        await client.query('ROLLBACK');
        console.error(`Migration ${version} failed:`, err.message);
        process.exit(1);
      }
    }

    console.log(`Applied ${appliedCount} migration(s).`);
  } finally {
    client.release();
    await pool.end();
  }
}

migrate().catch(err => {
  console.error(err);
  process.exit(1);
});