import type pg from 'pg'
import type { InMemoryPondokStore } from './store'

const RUNTIME_STATE_KEY = 'pondok_main_v4'

let pgActive = false
let persistQueue: Promise<void> = Promise.resolve()

export function isPgPersistenceActive(): boolean {
  return pgActive
}

export async function initPgPersistence(
  pool: pg.Pool,
  isMockDb: boolean,
  store: InMemoryPondokStore,
): Promise<{ mode: 'postgresql' | 'memory'; hydrated: boolean }> {
  if (isMockDb) {
    pgActive = false
    return { mode: 'memory', hydrated: false }
  }

  try {
    await pool.query('SELECT 1')
    await pool.query(`
      CREATE TABLE IF NOT EXISTS pondok_runtime_state (
        id text PRIMARY KEY,
        state_json jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `)

    const res = await pool.query<{ state_json: unknown }>(
      'SELECT state_json FROM pondok_runtime_state WHERE id = $1',
      [RUNTIME_STATE_KEY],
    )

    pgActive = true
    if (res.rows.length > 0 && res.rows[0]?.state_json) {
      store.hydrateSnapshot(res.rows[0].state_json)
      return { mode: 'postgresql', hydrated: true }
    }

    await persistStoreToPg(pool, store)
    return { mode: 'postgresql', hydrated: false }
  } catch (err) {
    console.warn('[Pondok TRX] PostgreSQL tidak dapat dijangkau, berjalan dengan store memori:', err)
    pgActive = false
    return { mode: 'memory', hydrated: false }
  }
}

export function persistStoreToPg(pool: pg.Pool, store: InMemoryPondokStore): Promise<void> {
  if (!pgActive) return Promise.resolve()

  const snapshot = store.serializeSnapshot()
  persistQueue = persistQueue
    .catch(() => {})
    .then(async () => {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query(
          `INSERT INTO pondok_runtime_state (id, state_json, updated_at)
           VALUES ($1, $2::jsonb, now())
           ON CONFLICT (id)
           DO UPDATE SET state_json = EXCLUDED.state_json, updated_at = now()`,
          [RUNTIME_STATE_KEY, JSON.stringify(snapshot)],
        )
        await client.query('COMMIT')
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        throw err
      } finally {
        client.release()
      }
    })

  return persistQueue
}

export async function flushPgPersistence(): Promise<void> {
  await persistQueue.catch(() => {})
}
