import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { memoryStore } from '@pondok/db'
import { getGoldenRuleSummary, postReversalJournal } from '@pondok/domain'
import {
  rejectTopupSchema,
  requestReversalSchema,
  updatePolicySchema,
} from '@pondok/shared'
import { getClientTerminal, requireRoles } from '../plugins/auth'

export async function registerLedgerRoutes(api: FastifyInstance) {
  api.get('/ledger/summary', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'PIMPINAN',
      'OPERATOR_TEKNIS',
    ])
    if (!ctx) return

    const g = getGoldenRuleSummary(memoryStore)
    return {
      goldenRule: {
        totalDompetSantri: Number(g.totalDompetSantri),
        totalDompetKolektif: Number(g.totalDompetKolektif),
        totalHakUmkm: Number(g.totalHakUmkm),
        totalLiabilities: Number(g.totalLiabilities),
        totalKasPondok: Number(g.totalKasPondok),
        totalRekeningBank: Number(g.totalRekeningBank),
        totalUangMuka: Number(g.totalUangMuka),
        totalAssets: Number(g.totalAssets),
        discrepancy: Number(g.discrepancy),
        isBalanced: g.isBalanced,
      },
      policy: {
        pondokName: memoryStore.policy.pondokName,
        pondokAddress: memoryStore.policy.pondokAddress,
        defaultDailyLimitRupiah: Number(memoryStore.policy.defaultDailyLimitRupiah),
        guardianMaxDailyLimitRupiah: Number(memoryStore.policy.guardianMaxDailyLimitRupiah),
        topupMakerCheckerThresholdRupiah: Number(
          memoryStore.policy.topupMakerCheckerThresholdRupiah,
        ),
        largeTransactionThresholdRupiah: Number(
          memoryStore.policy.largeTransactionThresholdRupiah,
        ),
        cashSettlementExpiryMinutes: memoryStore.policy.cashSettlementExpiryMinutes,
        autoDailyWaRecapEnabled: memoryStore.policy.autoDailyWaRecapEnabled,
        dailyWaRecapHourWib: memoryStore.policy.dailyWaRecapHourWib,
      },
    }
  })

  api.patch('/ledger/policy', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'PIMPINAN'])
    if (!ctx) return

    const parsed = updatePolicySchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Parameter kebijakan tidak valid' })
    }

    memoryStore.policy = {
      ...memoryStore.policy,
      defaultDailyLimitRupiah: BigInt(parsed.data.defaultDailyLimitRupiah),
      topupMakerCheckerThresholdRupiah: BigInt(parsed.data.topupMakerCheckerThresholdRupiah),
      largeTransactionThresholdRupiah: BigInt(parsed.data.largeTransactionThresholdRupiah),
    }

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'UPDATE_POLICY',
      targetType: 'POLICY',
      targetId: 'system_policy',
      terminal: getClientTerminal(req),
      reason: 'Pembaruan parameter kebijakan dasar',
      metadataJson: parsed.data,
    })

    return { policy: parsed.data }
  })

  api.get('/ledger/accounts', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'PIMPINAN',
    ])
    if (!ctx) return

    const accounts = Array.from(memoryStore.ledgerAccounts.values()).map((a) => ({
      ...a,
      balanceRupiah: Number(a.balanceRupiah),
    }))
    return { accounts }
  })

  api.get('/ledger/accounts/:id/mutations', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'PIMPINAN',
    ])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const account = memoryStore.ledgerAccounts.get(id)
    if (!account) return reply.code(404).send({ error: 'Akun ledger tidak ditemukan' })

    const entries = memoryStore.ledgerEntries
      .filter((e) => e.accountId === id)
      .map((e) => {
        const journal = memoryStore.ledgerJournals.find((j) => j.id === e.journalId)
        return {
          ...e,
          amountRupiah: Number(e.amountRupiah),
          referenceType: journal?.referenceType ?? '-',
          referenceId: journal?.referenceId ?? '-',
          description: journal?.description ?? '-',
        }
      })
      .reverse()

    return {
      account: { ...account, balanceRupiah: Number(account.balanceRupiah) },
      mutations: entries,
    }
  })

  api.get('/ledger/journals', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'PIMPINAN',
    ])
    if (!ctx) return

    const journals = [...memoryStore.ledgerJournals].reverse().map((j) => {
      const entries = memoryStore.ledgerEntries
        .filter((e) => e.journalId === j.id)
        .map((e) => {
          const acc = memoryStore.ledgerAccounts.get(e.accountId)
          return {
            ...e,
            accountLabel: acc?.label ?? e.accountId,
            amountRupiah: Number(e.amountRupiah),
          }
        })
      const createdBy = memoryStore.users.get(j.createdByUserId)
      const approvedBy = j.approvedByUserId ? memoryStore.users.get(j.approvedByUserId) : null
      return {
        ...j,
        createdByName: createdBy?.fullName ?? j.createdByUserId,
        approvedByName: approvedBy?.fullName ?? null,
        entries,
      }
    })

    const reversalRequests = Array.from(memoryStore.reversalRequests.values())
      .reverse()
      .map((r) => ({
        ...r,
        requestedByName: memoryStore.users.get(r.requestedByUserId)?.fullName ?? r.requestedByUserId,
        approvedByName: r.approvedByUserId
          ? (memoryStore.users.get(r.approvedByUserId)?.fullName ?? r.approvedByUserId)
          : null,
      }))

    return { journals, reversalRequests }
  })

  // Pengajuan jurnal pembalik (memerlukan persetujuan orang kedua)
  api.post('/ledger/reversals', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const parsed = requestReversalSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Jurnal dan alasan pembalikan wajib diisi' })
    }

    const original = memoryStore.ledgerJournals.find((j) => j.id === parsed.data.journalId)
    if (!original) return reply.code(404).send({ error: 'Jurnal tidak ditemukan' })

    const alreadyReversed = memoryStore.ledgerJournals.some(
      (j) => j.reversalOfJournalId === original.id,
    )
    if (alreadyReversed) {
      return reply.code(409).send({ error: 'Jurnal ini sudah dibalik sebelumnya' })
    }

    const reqRecord = {
      id: `revreq_${crypto.randomUUID()}`,
      journalId: original.id,
      reason: parsed.data.reason,
      requestedByUserId: ctx.user.id,
      approvedByUserId: null,
      reversalJournalId: null,
      status: 'MENUNGGU' as const,
      rejectionReason: null,
      createdAt: new Date().toISOString(),
      decidedAt: null,
    }
    memoryStore.reversalRequests.set(reqRecord.id, reqRecord)

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'REQUEST_JOURNAL_REVERSAL',
      targetType: 'JOURNAL',
      targetId: original.id,
      terminal: getClientTerminal(req),
      reason: parsed.data.reason,
      metadataJson: { reversalRequestId: reqRecord.id },
    })

    return { reversalRequest: reqRecord }
  })

  api.post('/ledger/reversals/:id/approve', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'PIMPINAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const reqRecord = memoryStore.reversalRequests.get(id)
    if (!reqRecord) return reply.code(404).send({ error: 'Pengajuan pembalik tidak ditemukan' })
    if (reqRecord.status !== 'MENUNGGU') {
      return reply.code(409).send({ error: 'Pengajuan pembalik sudah diproses' })
    }
    if (reqRecord.requestedByUserId === ctx.user.id) {
      return reply
        .code(403)
        .send({ error: 'Pengaju tidak boleh menyetujui jurnal pembaliknya sendiri (wajib 2 orang)' })
    }

    try {
      const { journal } = postReversalJournal(memoryStore, {
        originalJournalId: reqRecord.journalId,
        reason: reqRecord.reason,
        requestedByUserId: reqRecord.requestedByUserId,
        approvedByUserId: ctx.user.id,
        idempotencyKey: `rev_${reqRecord.id}`,
      })

      reqRecord.status = 'DISETUJUI'
      reqRecord.approvedByUserId = ctx.user.id
      reqRecord.reversalJournalId = journal.id
      reqRecord.decidedAt = new Date().toISOString()

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'APPROVE_JOURNAL_REVERSAL',
        targetType: 'JOURNAL',
        targetId: journal.id,
        terminal: getClientTerminal(req),
        reason: reqRecord.reason,
        metadataJson: {
          reversalRequestId: reqRecord.id,
          originalJournalId: reqRecord.journalId,
        },
      })

      return { reversalRequest: reqRecord, reversalJournalId: journal.id }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal membalik jurnal'
      return reply.code(400).send({ error: msg })
    }
  })

  api.post('/ledger/reversals/:id/reject', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'PIMPINAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const reqRecord = memoryStore.reversalRequests.get(id)
    if (!reqRecord) return reply.code(404).send({ error: 'Pengajuan pembalik tidak ditemukan' })
    if (reqRecord.status !== 'MENUNGGU') {
      return reply.code(409).send({ error: 'Pengajuan pembalik sudah diproses' })
    }

    const parsed = rejectTopupSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Alasan penolakan wajib diisi' })
    }

    reqRecord.status = 'DITOLAK'
    reqRecord.approvedByUserId = ctx.user.id
    reqRecord.rejectionReason = parsed.data.reason
    reqRecord.decidedAt = new Date().toISOString()

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'REJECT_JOURNAL_REVERSAL',
      targetType: 'REVERSAL_REQUEST',
      targetId: reqRecord.id,
      terminal: getClientTerminal(req),
      reason: parsed.data.reason,
      metadataJson: {},
    })

    return { reversalRequest: reqRecord }
  })
}
