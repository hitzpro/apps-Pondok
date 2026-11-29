import pg from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'

const connectionString = process.env.DATABASE_URL
if (!connectionString) throw new Error('DATABASE_URL belum di-set')

export const pool = new pg.Pool({ connectionString, max: 10 })
export const db = drizzle({ client: pool })

export async function checkDb() {
  await pool.query('select 1')
}