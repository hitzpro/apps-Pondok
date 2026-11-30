import Fastify, { type FastifyInstance } from 'fastify'
import helmet from '@fastify/helmet'
import { checkDb } from '@pondok/db'
import { registerAuthRoutes } from './modules/auth.routes'
import { registerMasterRoutes } from './modules/master.routes'
import { registerLedgerRoutes } from './modules/ledger.routes'
import { registerTopupRoutes } from './modules/topup.routes'
import { registerAuditRoutes } from './modules/audit.routes'
import { registerPinRoutes } from './modules/pin.routes'
import { registerPosRoutes } from './modules/pos.routes'
import { registerBiometricRoutes } from './modules/biometric.routes'
import { registerPhase3Routes } from './modules/phase3.routes'

export async function buildApp(options?: { logger?: boolean | object }): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options?.logger ?? false,
  })

  await app.register(helmet, {
    contentSecurityPolicy: false,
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
          return { status: 'ok', db: result.mock ? 'mock' : 'up' }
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
      await registerAuditRoutes(api)
    },
    { prefix: '/api' },
  )

  return app
}
