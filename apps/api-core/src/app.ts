import Fastify, { type FastifyInstance } from 'fastify'
import helmet from '@fastify/helmet'
import { checkDb, isPgPersistenceActive, memoryStore, persistStoreToPg, pool } from '@pondok/db'
import { registerAuthRoutes } from './modules/auth.routes'
import { registerMasterRoutes } from './modules/master.routes'
import { registerLedgerRoutes } from './modules/ledger.routes'
import { registerTopupRoutes } from './modules/topup.routes'
import { registerAuditRoutes } from './modules/audit.routes'
import { registerPinRoutes } from './modules/pin.routes'
import { registerPosRoutes } from './modules/pos.routes'
import { registerBiometricRoutes } from './modules/biometric.routes'
import { registerPhase3Routes } from './modules/phase3.routes'
import { registerGuardianRoutes } from './modules/guardian.routes'
import { registerReportRoutes } from './modules/report.routes'
import { registerOpsRoutes } from './modules/ops.routes'
import { startBackgroundWorker, stopBackgroundWorker } from './worker'

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export async function buildApp(options?: { logger?: boolean | object }): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options?.logger ?? false,
    bodyLimit: 2 * 1024 * 1024,
  })

  await app.register(helmet, {
    contentSecurityPolicy: false,
  })

  app.addHook('onReady', async () => {
    startBackgroundWorker(app)
  })

  app.addHook('onClose', async () => {
    stopBackgroundWorker()
  })

  app.addHook('onResponse', async (req, reply) => {
    if (
      isPgPersistenceActive() &&
      MUTATING_METHODS.has(req.method.toUpperCase()) &&
      reply.statusCode < 500
    ) {
      await persistStoreToPg(pool, memoryStore).catch((err) => {
        app.log.error(err, 'Gagal menyimpan snapshot transaksi ke PostgreSQL')
      })
    }
  })

  await app.register(
    async (api) => {
      api.get('/health', async () => ({
        status: 'ok',
        service: 'api-core',
        time: new Date().toISOString(),
      }))

      api.get('/health/db', async (_req, reply) => {
        try {
          const result = await checkDb()
          return {
            status: 'ok',
            db: result.mock ? 'mock' : 'up',
            persistence: isPgPersistenceActive() ? 'postgresql' : 'memory',
          }
        } catch (err) {
          api.log.error(err)
          return reply.code(503).send({ status: 'error', db: 'down' })
        }
      })

      await registerAuthRoutes(api)
      await registerMasterRoutes(api)
      await registerLedgerRoutes(api)
      await registerTopupRoutes(api)
      await registerPinRoutes(api)
      await registerPosRoutes(api)
      await registerBiometricRoutes(api)
      await registerPhase3Routes(api)
      await registerGuardianRoutes(api)
      await registerReportRoutes(api)
      await registerOpsRoutes(api)
      await registerAuditRoutes(api)
    },
    { prefix: '/api' },
  )

  return app
}
