import type { FastifyInstance } from 'fastify'
import { memoryStore } from '@pondok/db'
import { requireRoles } from '../plugins/auth'

export async function registerAuditRoutes(api: FastifyInstance) {
  api.get('/audit-logs', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'PIMPINAN',
      'OPERATOR_TEKNIS',
    ])
    if (!ctx) return

    return {
      logs: [...memoryStore.auditLogs].reverse().slice(0, 200),
    }
  })
}
