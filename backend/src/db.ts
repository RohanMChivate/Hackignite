import { Pool, PoolClient } from 'pg';
import { config } from './config.js';

export const pool = new Pool({
  connectionString: config.databaseUrl,
  max: 20,
  idleTimeoutMillis: 30000,
});

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_ROLES = new Set(['citizen', 'responder', 'coordinator']);

/**
 * Runs a query callback inside a PostgreSQL transaction scoped to `app_user`
 * with `app.current_user_id` and `app.current_user_role` set locally so all
 * Row-Level Security (RLS) policies are strictly enforced by PostgreSQL.
 */
export async function withUserRlsContext<T>(
  userId: string,
  userRole: string,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  if (!UUID_REGEX.test(userId)) {
    throw new Error('Invalid user UUID for RLS context');
  }
  if (!VALID_ROLES.has(userRole)) {
    throw new Error('Invalid user role for RLS context');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE app_user');
    await client.query(`SELECT set_config('app.current_user_id', $1, true)`, [userId]);
    await client.query(`SELECT set_config('app.current_user_role', $1, true)`, [userRole]);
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

/**
 * Runs a server-side coordination/worker transaction with owner privileges
 * (used ONLY by auth login, background timer/escalation workers, and clustering).
 */
export async function withServiceDb<T>(
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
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

/**
 * Ensures idempotent schema additions exist on already-initialized Docker volumes.
 */
export async function ensureSchemaMigrations(): Promise<void> {
  await withServiceDb(async (client) => {
    await client.query(`
      ALTER TABLE trusted_contacts
      ADD COLUMN IF NOT EXISTS override_phone TEXT;
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS external_contacts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        full_name TEXT NOT NULL,
        phone TEXT NOT NULL,
        tier TEXT NOT NULL CHECK (tier IN ('primary', 'secondary')),
        relationship TEXT NOT NULL DEFAULT 'Trusted Contact',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await client.query(`ALTER TABLE external_contacts ENABLE ROW LEVEL SECURITY;`);
    await client.query(`DROP POLICY IF EXISTS ec_all_policy ON external_contacts;`);
    await client.query(`
      CREATE POLICY ec_all_policy ON external_contacts
        FOR ALL
        USING (owner_user_id = current_app_user_id())
        WITH CHECK (owner_user_id = current_app_user_id());
    `);
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON external_contacts TO app_user;`);
  });
}
