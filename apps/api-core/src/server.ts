import { pool } from '@pondok/db'
import { buildApp } from './app'

const app = await buildApp({
  logger: { transport: { target: 'pino-pretty' } },
})

const host = process.env.API_HOST?.trim() || '0.0.0.0'
const rawPort = process.env.API_PORT?.trim()
const port = rawPort && Number.isFinite(Number(rawPort)) ? Number(rawPort) : 3100
await app.listen({ host, port })

const shutdown = async () => {
  await app.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)