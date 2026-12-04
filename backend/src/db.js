import pg from 'pg';

const { Pool } = pg;

// L-5: fail closed in production — never fall back to the weak local
// rodic/rodic credentials on a deployed environment. Local dev and tests
// (NODE_ENV unset) keep the documented local fallback.
if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required in production (refusing the local-dev fallback)');
}

export const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ||
    'postgres://rodic:rodic@127.0.0.1:5432/rodic',
  max: 10,
});

pool.on('error', (err) => console.error('[db] idle client error', err.message));

export async function query(text, params) {
  return pool.query(text, params);
}

/** Run `fn` inside a transaction; the client is released afterwards. */
export async function withTx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
