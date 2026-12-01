import pg from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import * as schema from './schema/index'

export * from './schema/index'
export * from './store'
export * from './pgPersistence'

const connectionString = process.env.DATABASE_URL

function createDatabaseClient() {
  if (connectionString) {
    const pgPool = new pg.Pool({ connectionString, max: 10 })
    const pgDb = drizzle({ client: pgPool, schema })
    return { pool: pgPool, db: pgDb, isMockDb: false }
  }

  console.warn('[AI Studio] DATABASE_URL not set — using in-memory transactional store')
  const noOp = {
    findMany: async () => [],
    findFirst: async () => null,
    findUnique: async () => null,
    create: async (d: { data?: unknown }) => d?.data ?? {},
    update: async (d: { data?: unknown }) => d?.data ?? {},
    delete: async () => ({}),
  }
  const mockPool = {
    query: async () => ({ rows: [] }),
    connect: async () => ({
      query: async () => ({ rows: [] }),
      release: () => {},
    }),
    end: async () => {},
  } as unknown as pg.Pool
  const mockDb = new Proxy({} as ReturnType<typeof drizzle<typeof schema>>, {
    get: (_, prop) =>
      prop === 'query'
        ? new Proxy({}, { get: () => noOp })
        : async () => [],
  })
  return { pool: mockPool, db: mockDb, isMockDb: true }
}

const client = createDatabaseClient()

export const pool = client.pool
export const db = client.db
export let isMockDb = client.isMockDb

export async function checkDb(): Promise<{ mock: boolean }> {
  if (isMockDb) {
    return { mock: true }
  }
  try {
    await pool.query('select 1')
    return { mock: false }
  } catch {
    console.warn('[AI Studio] PostgreSQL unreachable — using in-memory transactional store')
    isMockDb = true
    return { mock: true }
  }
}