import pg from 'pg';

const { Pool } = pg;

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
