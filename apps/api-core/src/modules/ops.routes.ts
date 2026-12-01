import type { FastifyInstance } from 'fastify'
import { isPgPersistenceActive, memoryStore } from '@pondok/db'
import {
  createStudentBills,
  graduateAndRefundStudent,
  payStudentBill,
  promoteStudentsClass,
} from '@pondok/domain'
import {
  createBulkBillsSchema,
  formatRupiah,
  graduateStudentSchema,
  payBillSchema,
  promoteClassSchema,
  updateExtendedPolicySchema,
} from '@pondok/shared'
import { getAllowedClassIdsForUser, getClientTerminal, requireRoles } from '../plugins/auth'
import { runBackgroundMaintenanceTick } from '../worker'

export async function registerOpsRoutes(api: FastifyInstance) {
  // === 1. Kebijakan Dinamis Pondok ===
  api.get('/ops/policy', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'PIMPINAN',
      'OPERATOR_TEKNIS',
      'UMKM',
      'WALI_KELAS',
    ])
    if (!ctx) return

    return {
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

  api.patch('/ops/policy', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'PIMPINAN'])
    if (!ctx) return

    const parsed = updateExtendedPolicySchema.safeParse(req.body)
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Pengaturan kebijakan tidak valid' })
    }

    memoryStore.policy = {
      pondokName: parsed.data.pondokName,
      pondokAddress: parsed.data.pondokAddress,
      defaultDailyLimitRupiah: BigInt(parsed.data.defaultDailyLimitRupiah),
      guardianMaxDailyLimitRupiah: BigInt(parsed.data.guardianMaxDailyLimitRupiah),
      topupMakerCheckerThresholdRupiah: BigInt(parsed.data.topupMakerCheckerThresholdRupiah),
      largeTransactionThresholdRupiah: BigInt(parsed.data.largeTransactionThresholdRupiah),
      cashSettlementExpiryMinutes: parsed.data.cashSettlementExpiryMinutes,
      autoDailyWaRecapEnabled: parsed.data.autoDailyWaRecapEnabled,
      dailyWaRecapHourWib: parsed.data.dailyWaRecapHourWib,
    }

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'OPS_POLICY_UPDATED',
      targetType: 'POLICY',
      targetId: 'system_policy',
      terminal: getClientTerminal(req),
      reason: `Kebijakan pondok diperbarui oleh ${ctx.user.fullName}`,
      metadataJson: parsed.data,
    })

    return {
      policy: parsed.data,
    }
  })

  // === 2. Tagihan Rutin Pondok (SPP / Uang Makan / Asrama / Laundry) ===
  api.get('/ops/bills', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'WALI_KELAS',
      'PIMPINAN',
    ])
    if (!ctx) return

    const query = (req.query as { status?: string; classId?: string; category?: string } | undefined) ?? {}
    const allowed = getAllowedClassIdsForUser(ctx.user)

    const bills = Array.from(memoryStore.studentBills.values())
      .filter((b) => {
        const stu = memoryStore.students.get(b.studentId)
        if (!stu) return false
        if (allowed !== null && !allowed.has(stu.classId)) return false
        if (query.status && b.status !== query.status) return false
        if (query.classId && stu.classId !== query.classId) return false
        if (query.category && b.category !== query.category) return false
        return true
      })
      .reverse()
      .map((b) => {
        const stu = memoryStore.students.get(b.studentId)
        const cls = stu ? memoryStore.classes.get(stu.classId) : null
        const acc = stu ? memoryStore.ledgerAccounts.get(stu.ledgerAccountId) : null
        return {
          ...b,
          amountRupiah: Number(b.amountRupiah),
          studentName: stu?.fullName ?? '-',
          studentNis: stu?.nis ?? '-',
          className: cls?.name ?? '-',
          walletBalanceRupiah: Number(acc?.balanceRupiah ?? 0n),
        }
      })

    const tagihanAcc = memoryStore.ledgerAccounts.get('acc_tagihan_pondok')
    const classes = Array.from(memoryStore.classes.values()).map((c) => ({
      id: c.id,
      name: c.name,
    }))
    const students = Array.from(memoryStore.students.values())
      .filter((s) => allowed === null || allowed.has(s.classId))
      .map((s) => ({
        id: s.id,
        nis: s.nis,
        fullName: s.fullName,
        classId: s.classId,
        className: memoryStore.classes.get(s.classId)?.name ?? '-',
        status: s.status,
        walletBalanceRupiah: Number(memoryStore.ledgerAccounts.get(s.ledgerAccountId)?.balanceRupiah ?? 0n),
      }))

    return {
      collectedBalanceRupiah: Number(tagihanAcc?.balanceRupiah ?? 0n),
      bills,
      classes,
      students,
    }
  })

  api.post('/ops/bills', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const parsed = createBulkBillsSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Input pembuatan tagihan tidak valid' })
    }

    const allowed = getAllowedClassIdsForUser(ctx.user)
    if (allowed !== null) {
      if (parsed.data.targetClassId && !allowed.has(parsed.data.targetClassId)) {
        return reply.code(403).send({ error: 'Tidak memiliki akses ke kelas yang dipilih' })
      }
      if (!parsed.data.targetClassId && !parsed.data.targetStudentId) {
        return reply
          .code(403)
          .send({ error: 'Staf Keuangan hanya dapat menerbitkan tagihan untuk kelas tugasnya' })
      }
    }

    try {
      const created = createStudentBills(memoryStore, {
        category: parsed.data.category,
        title: parsed.data.title,
        periodLabel: parsed.data.periodLabel,
        amountRupiah: BigInt(parsed.data.amountRupiah),
        dueDate: parsed.data.dueDate,
        targetClassId: parsed.data.targetClassId ?? null,
        targetStudentId: parsed.data.targetStudentId ?? null,
        createdByUserId: ctx.user.id,
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'CREATE_STUDENT_BILLS',
        targetType: 'STUDENT_BILL',
        targetId: `batch_${Date.now()}`,
        terminal: getClientTerminal(req),
        reason: `Menerbitkan ${created.length} tagihan ${parsed.data.title} (${formatRupiah(parsed.data.amountRupiah)})`,
        metadataJson: {
          count: created.length,
          category: parsed.data.category,
          periodLabel: parsed.data.periodLabel,
          amountRupiah: parsed.data.amountRupiah,
        },
      })

      return {
        createdCount: created.length,
        bills: created.map((b) => ({ ...b, amountRupiah: Number(b.amountRupiah) })),
      }
    } catch (e) {
      return reply.code(400).send({
        error: e instanceof Error ? e.message : 'Gagal menerbitkan tagihan santri',
      })
    }
  })

  api.post('/ops/bills/:id/pay', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const parsed = payBillSchema.safeParse(req.body ?? {})
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input pembayaran tagihan tidak valid' })
    }

    try {
      const { bill, journalId } = payStudentBill(memoryStore, {
        billId: id,
        channel: parsed.data.channel,
        paidByUserId: ctx.user.id,
        note: parsed.data.note,
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'PAY_STUDENT_BILL',
        targetType: 'STUDENT_BILL',
        targetId: bill.id,
        terminal: getClientTerminal(req),
        reason: `Pelunasan tagihan ${bill.billNo} (${parsed.data.channel})`,
        metadataJson: {
          billNo: bill.billNo,
          amountRupiah: Number(bill.amountRupiah),
          channel: parsed.data.channel,
          journalId,
        },
      })

      return {
        bill: { ...bill, amountRupiah: Number(bill.amountRupiah) },
        journalId,
      }
    } catch (e) {
      return reply.code(400).send({
        error: e instanceof Error ? e.message : 'Gagal melunasi tagihan',
      })
    }
  })

  api.post('/ops/bills/:id/cancel', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const bill = memoryStore.studentBills.get(id)
    if (!bill) return reply.code(404).send({ error: 'Tagihan tidak ditemukan' })
    if (bill.status !== 'BELUM_BAYAR') {
      return reply.code(409).send({ error: `Tagihan berstatus ${bill.status} tidak dapat dibatalkan` })
    }

    bill.status = 'DIBATALKAN'
    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'CANCEL_STUDENT_BILL',
      targetType: 'STUDENT_BILL',
      targetId: bill.id,
      terminal: getClientTerminal(req),
      reason: `Pembatalan tagihan ${bill.billNo}`,
      metadataJson: { billNo: bill.billNo },
    })

    return { bill: { ...bill, amountRupiah: Number(bill.amountRupiah) } }
  })

  // === 3. Kenaikan Kelas Massal & Kelulusan / Pengembalian Saldo Alumni ===
  api.post('/ops/promote-class', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN'])
    if (!ctx) return

    const parsed = promoteClassSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input kenaikan kelas tidak valid' })
    }

    try {
      const result = promoteStudentsClass(memoryStore, {
        fromClassId: parsed.data.fromClassId,
        toClassId: parsed.data.toClassId,
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'PROMOTE_STUDENTS_CLASS',
        targetType: 'CLASS',
        targetId: parsed.data.toClassId,
        terminal: getClientTerminal(req),
        reason:
          parsed.data.note?.trim() ||
          `Kenaikan kelas massal ${result.movedCount} santri dari ${result.fromClassName} ke ${result.toClassName}`,
        metadataJson: result,
      })

      return result
    } catch (e) {
      return reply.code(400).send({
        error: e instanceof Error ? e.message : 'Gagal memproses kenaikan kelas massal',
      })
    }
  })

  api.post('/ops/graduate-student', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN'])
    if (!ctx) return

    const parsed = graduateStudentSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Input kelulusan/refund tidak valid' })
    }

    try {
      const res = graduateAndRefundStudent(memoryStore, {
        studentId: parsed.data.studentId,
        newStatus: parsed.data.newStatus,
        refundChannel: parsed.data.refundChannel,
        reason: parsed.data.reason,
        actorUserId: ctx.user.id,
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'GRADUATE_REFUND_STUDENT',
        targetType: 'STUDENT',
        targetId: res.studentId,
        terminal: getClientTerminal(req),
        reason: `${res.studentName} -> ${res.newStatus} (pengembalian saldo ${formatRupiah(res.refundedRupiah)})`,
        metadataJson: {
          newStatus: res.newStatus,
          refundedRupiah: Number(res.refundedRupiah),
          refundChannel: parsed.data.refundChannel,
          journalId: res.journalId,
        },
      })

      return {
        studentId: res.studentId,
        studentName: res.studentName,
        newStatus: res.newStatus,
        refundedRupiah: Number(res.refundedRupiah),
        journalId: res.journalId,
      }
    } catch (e) {
      return reply.code(400).send({
        error: e instanceof Error ? e.message : 'Gagal memproses kelulusan & refund saldo',
      })
    }
  })

  // === 4. Background Worker Status & Backup Snapshot JSON ===
  api.get('/ops/worker-status', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'PIMPINAN', 'OPERATOR_TEKNIS'])
    if (!ctx) return

    return {
      workerEnabled:
        process.env.DISABLE_BACKGROUND_WORKER !== 'true' && process.env.NODE_ENV !== 'test',
      persistenceMode: isPgPersistenceActive() ? 'postgresql' : 'memory',
      waProvider: process.env.WA_GATEWAY_PROVIDER?.trim().toLowerCase() || 'generic',
      waWebhookConfigured: Boolean(process.env.WA_GATEWAY_WEBHOOK_URL?.trim()),
      workerState: memoryStore.workerState,
    }
  })

  api.post('/ops/worker/run-now', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'OPERATOR_TEKNIS'])
    if (!ctx) return

    const body = (req.body as { forceDailyRecap?: boolean } | undefined) ?? {}
    const res = await runBackgroundMaintenanceTick({
      forceDailyRecap: Boolean(body.forceDailyRecap),
    })

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'OPS_WORKER_MANUAL_RUN',
      targetType: 'SYSTEM',
      targetId: 'background_worker',
      terminal: getClientTerminal(req),
      reason: `Eksekusi manual pemeliharaan (${res.sweptSettlementCount} settlement expired, ${res.dailyRecapQueuedCount} rekap WA)`,
      metadataJson: res,
    })

    return res
  })

  api.get('/ops/backup-snapshot', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'OPERATOR_TEKNIS'])
    if (!ctx) return

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'EXPORT_BACKUP_SNAPSHOT',
      targetType: 'SYSTEM',
      targetId: 'pondok_runtime_state',
      terminal: getClientTerminal(req),
      reason: 'Ekspor backup JSON snapshot oleh admin/operator',
      metadataJson: {},
    })

    const dateTag = new Date().toISOString().slice(0, 10)
    reply.header('Content-Type', 'application/json; charset=utf-8')
    reply.header('Content-Disposition', `attachment; filename="pondok-trx-backup-${dateTag}.json"`)
    return {
      exportedAt: new Date().toISOString(),
      snapshot: memoryStore.serializeSnapshot(),
    }
  })
}
