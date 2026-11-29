import Fastify from 'fastify'
import helmet from '@fastify/helmet'
import { checkDb, pool } from '@pondok/db'

const app = Fastify({
  logger: { transport: { target: 'pino-pretty' } },
})

await app.register(helmet)

await app.register(
  async (api) => {
    api.get('/health', async () => ({
      status: 'ok',
      service: 'api-core',
      time: new Date().toISOString(),
    }))

    api.get('/health/db', async (_req, reply) => {
      try {
        await checkDb()
        return { status: 'ok', db: 'up' }
      } catch (err) {
        api.log.error(err)
        return reply.code(503).send({ status: 'error', db: 'down' })
      }
    })
  },
  { prefix: '/api' },
)

const host = process.env.API_HOST ?? '127.0.0.1'
const port = Number(process.env.API_PORT ?? 3100)
await app.listen({ host, port })

const shutdown = async () => {
  await app.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)