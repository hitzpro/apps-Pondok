import type { FastifyInstance } from 'fastify'
import { memoryStore } from '@pondok/db'
import {
  approveCollectiveWithdrawal,
  approveUmkmSettlement,
  completeCollectiveWithdrawal,
  contributeToCollectiveFund,
  createCollectiveFund,
  disburseCollectiveAdvance,
  enqueueWhatsappMessage,
  getStudentDailySpentWib,
  handoverUmkmCashSettlement,
  payCollectiveFundWithStudentPin,
  processWhatsappOutboxBatch,
  rejectCollectiveWithdrawal,
  requestCollectiveWithdrawal,
  requestUmkmSettlement,
  settleCollectiveExpense,
  sweepExpiredCashSettlements,
} from '@pondok/domain'
import {
  collectiveAdvanceSchema,
  collectiveContributionSchema,
  collectivePinPaySchema,
  collectiveSettleSchema,
  createCollectiveFundSchema,
  createSettlementSchema,
  formatRupiah,
  getWibDateKey,
  handoverSettlementSchema,
  rejectCollectiveWithdrawalSchema,
  rejectSettlementSchema,
  requestCollectiveWithdrawalSchema,
} from '@pondok/shared'
import {
  getAllowedClassIdsForUser,
  getClientTerminal,
  requireRoles,
} from '../plugins/auth'

export async function registerPhase3Routes(api: FastifyInstance) {
  // === 1. Settlement / Pencairan Hak UMKM (Maker-Checker + Jadwal & Bukti Digital) ===
  api.get('/settlements', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'UMKM',
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'PIMPINAN',
    ])
    if (!ctx) return

    const expiredList = sweepExpiredCashSettlements(memoryStore)
    for (const exp of expiredList) {
      memoryStore.appendAudit({
        actorUserId: null,
        actorUsername: 'system',
        actorRole: null,
        action: 'UMKM_SETTLEMENT_CASH_EXPIRED',
        targetType: 'UMKM_SETTLEMENT',
        targetId: exp.id,
        terminal: 'timer',
        reason: exp.rejectionReason,
        metadataJson: {
          umkmId: exp.umkmId,
          amountRupiah: Number(exp.amountRupiah),
          digitalVoucherCode: exp.digitalVoucherCode,
        },
      })
    }

    const umkmBalances = Array.from(memoryStore.umkmMerchants.values())
      .filter((u) => ctx.user.role !== 'UMKM' || u.userId === ctx.user.id)
      .map((u) => {
        const acc = memoryStore.ledgerAccounts.get(u.ledgerAccountId)
        return {
          id: u.id,
          name: u.name,
          category: u.category,
          settlementRule: u.settlementRule,
          balanceRupiah: Number(acc?.balanceRupiah ?? 0n),
        }
      })

    const allowedUmkmIds = new Set(umkmBalances.map((u) => u.id))
    const settlements = Array.from(memoryStore.umkmSettlements.values())
      .filter((s) => allowedUmkmIds.has(s.umkmId))
      .reverse()
      .map((s) => {
        const umkm = memoryStore.umkmMerchants.get(s.umkmId)
        const requester = memoryStore.users.get(s.requestedByUserId)
        const approver = s.approvedByUserId ? memoryStore.users.get(s.approvedByUserId) : null
        const handoverUser = s.cashHandedOverByUserId
          ? memoryStore.users.get(s.cashHandedOverByUserId)
          : null
        return {
          ...s,
          amountRupiah: Number(s.amountRupiah),
          umkmName: umkm?.name ?? '-',
          requestedByName: requester?.fullName ?? s.requestedByUserId,
          approvedByName: approver?.fullName ?? null,
          cashHandedOverByName: handoverUser?.fullName ?? null,
        }
      })

    return { umkmBalances, settlements }
  })

  api.post('/settlements', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['UMKM', 'STAF_KEUANGAN', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const parsed = createSettlementSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Input settlement tidak valid' })
    }

    const umkm = memoryStore.umkmMerchants.get(parsed.data.umkmId)
    if (!umkm) return reply.code(404).send({ error: 'Unit UMKM tidak ditemukan' })
    if (ctx.user.role === 'UMKM' && umkm.userId !== ctx.user.id) {
      return reply
        .code(403)
        .send({ error: 'Anda hanya dapat mengajukan pencairan unit UMKM milik Anda' })
    }

    try {
      const rec = requestUmkmSettlement(memoryStore, {
        umkmId: umkm.id,
        amountRupiah: BigInt(parsed.data.amountRupiah),
        channel: parsed.data.channel,
        pickupSchedule: parsed.data.pickupSchedule,
        note: parsed.data.note,
        requestedByUserId: ctx.user.id,
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'UMKM_SETTLEMENT_REQUESTED',
        targetType: 'UMKM_SETTLEMENT',
        targetId: rec.id,
        terminal: getClientTerminal(req),
        reason: parsed.data.note ?? `Pengajuan pencairan ${umkm.name} (${rec.pickupSchedule})`,
        metadataJson: {
          umkmId: umkm.id,
          amountRupiah: parsed.data.amountRupiah,
          channel: parsed.data.channel,
          pickupSchedule: rec.pickupSchedule,
        },
      })

      return { settlement: { ...rec, amountRupiah: Number(rec.amountRupiah) } }
    } catch (e) {
      return reply
        .code(400)
        .send({ error: e instanceof Error ? e.message : 'Gagal mengajukan pencairan' })
    }
  })

  api.post('/settlements/:id/approve', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN', 'PIMPINAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    try {
      const updated = approveUmkmSettlement(memoryStore, {
        settlementId: id,
        approvedByUserId: ctx.user.id,
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'UMKM_SETTLEMENT_APPROVED',
        targetType: 'UMKM_SETTLEMENT',
        targetId: updated.id,
        terminal: getClientTerminal(req),
        reason: `Pencairan disetujui (${updated.settlementNo})`,
        metadataJson: {
          umkmId: updated.umkmId,
          amountRupiah: Number(updated.amountRupiah),
          journalId: updated.journalId,
          digitalVoucherCode: updated.digitalVoucherCode,
        },
      })

      return { settlement: { ...updated, amountRupiah: Number(updated.amountRupiah) } }
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Gagal menyetujui pencairan'
      const status = msg.includes('orang kedua') ? 403 : 400
      return reply.code(status).send({ error: msg })
    }
  })

  api.post('/settlements/:id/handover', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const parsed = handoverSettlementSchema.safeParse(req.body ?? {})
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input konfirmasi serah terima tidak valid' })
    }

    try {
      const updated = handoverUmkmCashSettlement(memoryStore, {
        settlementId: id,
        handedOverByUserId: ctx.user.id,
        pickupCode: parsed.data.pickupCode,
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'UMKM_SETTLEMENT_CASH_HANDED_OVER',
        targetType: 'UMKM_SETTLEMENT',
        targetId: updated.id,
        terminal: getClientTerminal(req),
        reason: parsed.data.note ?? `Serah terima tunai loket (${updated.settlementNo})`,
        metadataJson: { digitalVoucherCode: updated.digitalVoucherCode },
      })

      return { settlement: { ...updated, amountRupiah: Number(updated.amountRupiah) } }
    } catch (e) {
      return reply
        .code(400)
        .send({ error: e instanceof Error ? e.message : 'Gagal mengonfirmasi serah terima tunai' })
    }
  })

  api.post('/settlements/:id/reject', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN', 'PIMPINAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const settlement = memoryStore.umkmSettlements.get(id)
    if (!settlement) return reply.code(404).send({ error: 'Pengajuan pencairan tidak ditemukan' })
    if (settlement.status !== 'MENUNGGU') {
      return reply.code(409).send({ error: `Pengajuan sudah berstatus ${settlement.status}` })
    }

    const parsed = rejectSettlementSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Alasan penolakan wajib diisi' })
    }

    settlement.status = 'DITOLAK'
    settlement.approvedByUserId = ctx.user.id
    settlement.rejectionReason = parsed.data.reason
    settlement.decidedAt = new Date().toISOString()

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'UMKM_SETTLEMENT_REJECTED',
      targetType: 'UMKM_SETTLEMENT',
      targetId: settlement.id,
      terminal: getClientTerminal(req),
      reason: parsed.data.reason,
      metadataJson: {},
    })

    return { settlement: { ...settlement, amountRupiah: Number(settlement.amountRupiah) } }
  })

  // === 2. Antrean Notifikasi WhatsApp Wali Santri (Outbox Queue) ===
  api.get('/notifications/whatsapp', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'WALI_KELAS',
      'PIMPINAN',
    ])
    if (!ctx) return

    const allowed = getAllowedClassIdsForUser(ctx.user)
    const items = [...memoryStore.whatsappOutbox]
      .filter((item) => {
        if (allowed === null) return true
        const stu = memoryStore.students.get(item.studentId)
        return stu ? allowed.has(stu.classId) : false
      })
      .reverse()
      .slice(0, 150)
      .map((item) => {
        const stu = memoryStore.students.get(item.studentId)
        const cls = stu ? memoryStore.classes.get(stu.classId) : null
        return {
          ...item,
          studentName: stu?.fullName ?? '-',
          studentNis: stu?.nis ?? '-',
          className: cls?.name ?? '-',
        }
      })

    return { outbox: items }
  })

  api.post('/notifications/whatsapp/process', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN', 'OPERATOR_TEKNIS'])
    if (!ctx) return

    const body = (req.body as { ids?: string[] } | undefined) ?? {}
    const gatewayRaw = process.env.WA_GATEWAY_WEBHOOK_URL?.trim() || ''

    if (!gatewayRaw) {
      const res = processWhatsappOutboxBatch(memoryStore, body.ids)
      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'WHATSAPP_OUTBOX_PROCESSED',
        targetType: 'WHATSAPP_OUTBOX',
        targetId: `wa_batch_${Date.now()}`,
        terminal: getClientTerminal(req),
        reason: `Memproses ${res.sentCount} pesan antrean WhatsApp wali (simulasi lokal)`,
        metadataJson: res,
      })
      return { ...res, mode: 'simulation' }
    }

    let safeGatewayUrl: URL
    try {
      safeGatewayUrl = new URL(gatewayRaw)
    } catch {
      return reply.code(400).send({ error: 'WA_GATEWAY_WEBHOOK_URL tidak valid' })
    }
    if (safeGatewayUrl.protocol !== 'https:' && safeGatewayUrl.protocol !== 'http:') {
      return reply.code(400).send({ error: 'WA_GATEWAY_WEBHOOK_URL harus memakai skema http/https' })
    }
    const host = safeGatewayUrl.hostname.toLowerCase()
    const isBlockedPrivateHost =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.startsWith('169.254.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    if (isBlockedPrivateHost) {
      return reply
        .code(400)
        .send({ error: 'WA_GATEWAY_WEBHOOK_URL tidak boleh mengarah ke jaringan privat/lokal' })
    }

    const idSet = body.ids && body.ids.length > 0 ? new Set(body.ids) : null
    let processedCount = 0
    let sentCount = 0
    let failedCount = 0
    const nowIso = new Date().toISOString()

    for (const item of memoryStore.whatsappOutbox) {
      if (item.status !== 'TERJADWAL') continue
      if (idSet && !idSet.has(item.id)) continue
      processedCount += 1
      item.attempts += 1
      try {
        const resp = await fetch(safeGatewayUrl.toString(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: item.id,
            to: item.whatsappNumber,
            guardianName: item.guardianName,
            eventType: item.eventType,
            message: item.messageText,
          }),
          signal: AbortSignal.timeout(5000),
        })
        if (!resp.ok) {
          item.status = 'GAGAL'
          item.lastError = `HTTP ${resp.status}`
          failedCount += 1
        } else {
          item.status = 'TERKIRIM_SIMULASI'
          item.sentAt = nowIso
          item.lastError = null
          sentCount += 1
        }
      } catch (err) {
        item.status = 'GAGAL'
        item.lastError = err instanceof Error ? err.message : 'Timeout/Gagal koneksi gateway WA'
        failedCount += 1
      }
    }

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'WHATSAPP_OUTBOX_PROCESSED',
      targetType: 'WHATSAPP_OUTBOX',
      targetId: `wa_gw_${Date.now()}`,
      terminal: getClientTerminal(req),
      reason: `Kirim ${sentCount} pesan via WA Gateway (${failedCount} gagal)`,
      metadataJson: { processedCount, sentCount, failedCount },
    })

    return { processedCount, sentCount, failedCount, mode: 'gateway' }
  })

  api.post('/notifications/whatsapp/daily-recap', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'OPERATOR_TEKNIS',
    ])
    if (!ctx) return

    const todayWib = getWibDateKey()
    let queuedCount = 0

    for (const stu of memoryStore.students.values()) {
      if (stu.status !== 'AKTIF') continue
      const spentToday = getStudentDailySpentWib(memoryStore, stu.id)
      if (spentToday <= 0n) continue

      const eventTag = `REKAP_HARIAN_${todayWib}`
      const alreadyQueued = memoryStore.whatsappOutbox.some(
        (o) => o.studentId === stu.id && o.eventType === eventTag,
      )
      if (alreadyQueued) continue

      const acc = memoryStore.ledgerAccounts.get(stu.ledgerAccountId)
      const balance = acc?.balanceRupiah ?? 0n
      const rec = enqueueWhatsappMessage(memoryStore, {
        studentId: stu.id,
        eventType: eventTag,
        messageText: `[Pondok TRX] Rekap Harian (${todayWib}): Total belanja ananda ${stu.fullName} hari ini ${formatRupiah(spentToday)}. Sisa saldo dompet: ${formatRupiah(balance)}.`,
      })
      if (rec) queuedCount += 1
    }

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'WHATSAPP_DAILY_RECAP_QUEUED',
      targetType: 'WHATSAPP_OUTBOX',
      targetId: `recap_${todayWib}`,
      terminal: getClientTerminal(req),
      reason: `Buat rekap harian WA ${todayWib} (${queuedCount} santri)`,
      metadataJson: { todayWib, queuedCount },
    })

    return { todayWib, queuedCount }
  })

  // === 3. Dompet Kolektif & Uang Muka Kegiatan (Detail Status Santri & Bayar via PIN ke Ustadz) ===
  api.get('/collective-funds', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'WALI_KELAS',
      'PIMPINAN',
    ])
    if (!ctx) return

    const allowed = getAllowedClassIdsForUser(ctx.user)
    const classes = Array.from(memoryStore.classes.values())
      .filter((c) => allowed === null || allowed.has(c.id))
      .map((c) => ({ id: c.id, name: c.name }))

    const activeStudents = Array.from(memoryStore.students.values()).filter(
      (s) => s.status === 'AKTIF' && (allowed === null || allowed.has(s.classId)),
    )

    const funds = Array.from(memoryStore.collectiveFunds.values())
      .filter((f) => !f.targetClassId || allowed === null || allowed.has(f.targetClassId))
      .reverse()
      .map((f) => {
        const colAcc = memoryStore.ledgerAccounts.get(f.collectiveAccountId)
        const advAcc = memoryStore.ledgerAccounts.get(f.advanceAccountId)
        const creator = memoryStore.users.get(f.createdByUserId)
        const targetClass = f.targetClassId ? memoryStore.classes.get(f.targetClassId) : null

        const targetStudents = f.targetClassId
          ? activeStudents.filter((s) => s.classId === f.targetClassId)
          : activeStudents
        const paidStudentIds = new Set(
          memoryStore.collectiveContributions
            .filter((c) => c.fundId === f.id && c.studentId)
            .map((c) => c.studentId!),
        )
        const paidCount = targetStudents.filter((s) => paidStudentIds.has(s.id)).length
        const fundWithdrawals = Array.from(memoryStore.collectiveWithdrawals.values()).filter(
          (w) => w.fundId === f.id,
        )
        const pendingWithdrawalCount = fundWithdrawals.filter(
          (w) => w.status === 'MENUNGGU_KEUANGAN',
        ).length
        const disbursedTotalRupiah = fundWithdrawals
          .filter((w) => w.status === 'DICAIRKAN' || w.status === 'SELESAI')
          .reduce((sum, w) => sum + Number(w.amountRupiah), 0)

        return {
          ...f,
          targetAmountPerStudentRupiah: Number(f.targetAmountPerStudentRupiah),
          targetClassName: targetClass?.name ?? 'Semua Kelas',
          collectiveBalanceRupiah: Number(colAcc?.balanceRupiah ?? 0n),
          advanceBalanceRupiah: Number(advAcc?.balanceRupiah ?? 0n),
          pendingWithdrawalCount,
          disbursedTotalRupiah,
          totalTargetStudents: targetStudents.length,
          paidCount,
          unpaidCount: Math.max(0, targetStudents.length - paidCount),
          createdByName: creator?.fullName ?? f.createdByUserId,
        }
      })

    return { funds, classes }
  })

  api.get('/collective-funds/:id', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'WALI_KELAS',
      'PIMPINAN',
    ])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const fund = memoryStore.collectiveFunds.get(id)
    if (!fund) return reply.code(404).send({ error: 'Dompet kolektif tidak ditemukan' })

    const allowed = getAllowedClassIdsForUser(ctx.user)
    if (fund.targetClassId && allowed !== null && !allowed.has(fund.targetClassId)) {
      return reply.code(403).send({ error: 'Tidak memiliki akses ke dompet kelas ini' })
    }

    const colAcc = memoryStore.ledgerAccounts.get(fund.collectiveAccountId)
    const advAcc = memoryStore.ledgerAccounts.get(fund.advanceAccountId)
    const creator = memoryStore.users.get(fund.createdByUserId)
    const targetClass = fund.targetClassId ? memoryStore.classes.get(fund.targetClassId) : null

    const fundContributions = memoryStore.collectiveContributions.filter((c) => c.fundId === fund.id)
    const eligibleStudents = Array.from(memoryStore.students.values())
      .filter((s) => {
        if (s.status !== 'AKTIF') return false
        if (fund.targetClassId && s.classId !== fund.targetClassId) return false
        if (allowed !== null && !allowed.has(s.classId)) return false
        return true
      })
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'id'))

    const studentStatuses = eligibleStudents.map((s) => {
      const cls = memoryStore.classes.get(s.classId)
      const pinRec = memoryStore.studentPins.get(s.id)
      const walletAcc = memoryStore.ledgerAccounts.get(s.ledgerAccountId)
      const studentPayments = fundContributions.filter((c) => c.studentId === s.id)
      const totalPaidRupiah = studentPayments.reduce((sum, p) => sum + Number(p.amountRupiah), 0)
      const latest = studentPayments[studentPayments.length - 1] ?? null
      return {
        studentId: s.id,
        nis: s.nis,
        fullName: s.fullName,
        classId: s.classId,
        className: cls?.name ?? '-',
        absenNo: s.absenNo,
        photoUrl: s.photoUrl,
        pinStatus: !pinRec ? 'BELUM_ADA' : pinRec.isLocked ? 'TERKUNCI' : 'AKTIF',
        walletBalanceRupiah: Number(walletAcc?.balanceRupiah ?? 0n),
        paid: studentPayments.length > 0,
        totalPaidRupiah,
        lastPaidAt: latest?.createdAt ?? null,
        lastAuthMethod: latest?.authMethod ?? null,
      }
    })

    const contributions = [...fundContributions].reverse().map((c) => {
      const stu = c.studentId ? memoryStore.students.get(c.studentId) : null
      const cls = stu ? memoryStore.classes.get(stu.classId) : null
      const recUser = memoryStore.users.get(c.recordedByUserId)
      return {
        ...c,
        amountRupiah: Number(c.amountRupiah),
        studentName: stu?.fullName ?? null,
        studentNis: stu?.nis ?? null,
        className: cls?.name ?? null,
        recordedByName: recUser?.fullName ?? c.recordedByUserId,
      }
    })

    const journalHistory = [...memoryStore.ledgerJournals]
      .filter((j) => j.referenceId === fund.id)
      .reverse()
      .map((j) => {
        const actor = memoryStore.users.get(j.createdByUserId)
        const totalRupiah = memoryStore.ledgerEntries
          .filter((e) => e.journalId === j.id && e.direction === 'DEBIT')
          .reduce((sum, e) => sum + Number(e.amountRupiah), 0)
        return {
          id: j.id,
          referenceType: j.referenceType,
          description: j.description,
          reason: j.reason,
          amountRupiah: totalRupiah,
          createdByName: actor?.fullName ?? j.createdByUserId,
          createdAt: j.createdAt,
        }
      })

    const withdrawals = Array.from(memoryStore.collectiveWithdrawals.values())
      .filter((w) => w.fundId === fund.id)
      .reverse()
      .map((w) => {
        const reqUser = memoryStore.users.get(w.requestedByUserId)
        const appUser = w.approvedByUserId ? memoryStore.users.get(w.approvedByUserId) : null
        const compUser = w.completedByUserId ? memoryStore.users.get(w.completedByUserId) : null
        return {
          ...w,
          amountRupiah: Number(w.amountRupiah),
          requestedByName: reqUser?.fullName ?? w.requestedByUserId,
          approvedByName: appUser?.fullName ?? null,
          completedByName: compUser?.fullName ?? null,
        }
      })

    const collectiveBalanceRupiah = Number(colAcc?.balanceRupiah ?? 0n)
    const advanceBalanceRupiah = Number(advAcc?.balanceRupiah ?? 0n)
    const pendingWithdrawalRupiah = withdrawals
      .filter((w) => w.status === 'MENUNGGU_KEUANGAN')
      .reduce((sum, w) => sum + w.amountRupiah, 0)
    const disbursedTotalRupiah = withdrawals
      .filter((w) => w.status === 'DICAIRKAN' || w.status === 'SELESAI')
      .reduce((sum, w) => sum + w.amountRupiah, 0)

    return {
      fund: {
        ...fund,
        targetAmountPerStudentRupiah: Number(fund.targetAmountPerStudentRupiah),
        targetClassName: targetClass?.name ?? 'Semua Kelas',
        collectiveBalanceRupiah,
        advanceBalanceRupiah,
        pendingWithdrawalRupiah,
        disbursedTotalRupiah,
        availableBalanceRupiah: Math.max(
          0,
          collectiveBalanceRupiah - advanceBalanceRupiah - pendingWithdrawalRupiah,
        ),
        createdByName: creator?.fullName ?? fund.createdByUserId,
      },
      studentStatuses,
      contributions,
      withdrawals,
      journalHistory,
    }
  })

  api.post('/collective-funds', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const parsed = createCollectiveFundSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Input dompet kolektif tidak valid' })
    }

    try {
      const fund = createCollectiveFund(memoryStore, {
        name: parsed.data.name,
        description: parsed.data.description,
        targetAmountPerStudentRupiah: BigInt(parsed.data.targetAmountPerStudentRupiah ?? 0),
        targetClassId: parsed.data.targetClassId ?? null,
        createdByUserId: ctx.user.id,
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'COLLECTIVE_FUND_CREATED',
        targetType: 'COLLECTIVE_FUND',
        targetId: fund.id,
        terminal: getClientTerminal(req),
        reason: `Buat dompet kolektif ${fund.name}`,
        metadataJson: {
          targetAmountPerStudentRupiah: Number(fund.targetAmountPerStudentRupiah),
          targetClassId: fund.targetClassId,
        },
      })

      return {
        fund: {
          ...fund,
          targetAmountPerStudentRupiah: Number(fund.targetAmountPerStudentRupiah),
        },
      }
    } catch (e) {
      return reply
        .code(400)
        .send({ error: e instanceof Error ? e.message : 'Gagal membuat dompet kolektif' })
    }
  })

  api.post('/collective-funds/:id/pay-with-pin', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['WALI_KELAS', 'ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const parsed = collectivePinPaySchema.safeParse(req.body)
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Input pembayaran PIN tidak valid' })
    }

    const stu = memoryStore.students.get(parsed.data.studentId)
    if (!stu) return reply.code(404).send({ error: 'Santri tidak ditemukan' })

    const allowed = getAllowedClassIdsForUser(ctx.user)
    if (allowed !== null && !allowed.has(stu.classId)) {
      return reply
        .code(403)
        .send({ error: 'Anda hanya dapat memproses santri pada kelas tugas Anda' })
    }

    try {
      const { journal, contribution } = payCollectiveFundWithStudentPin(memoryStore, {
        fundId: id,
        studentId: stu.id,
        amountRupiah: BigInt(parsed.data.amountRupiah),
        pin: parsed.data.pin,
        note: parsed.data.note,
        actorUserId: ctx.user.id,
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'COLLECTIVE_PIN_PAYMENT',
        targetType: 'COLLECTIVE_FUND',
        targetId: id,
        terminal: getClientTerminal(req),
        reason: contribution.note,
        metadataJson: {
          studentId: stu.id,
          journalId: journal.id,
          amountRupiah: parsed.data.amountRupiah,
        },
      })

      return {
        journalId: journal.id,
        contribution: { ...contribution, amountRupiah: Number(contribution.amountRupiah) },
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Pembayaran iuran via PIN gagal'
      const status = msg.includes('PIN santri tidak cocok')
        ? 401
        : msg.includes('TERKUNCI')
          ? 423
          : 400
      return reply.code(status).send({ error: msg })
    }
  })

  api.post('/collective-funds/:id/contribute', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN', 'WALI_KELAS'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const parsed = collectiveContributionSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input setoran dana kolektif tidak valid' })
    }

    if (ctx.user.role === 'WALI_KELAS') {
      if (parsed.data.source !== 'KAS_PONDOK' || !parsed.data.studentId) {
        return reply.code(403).send({
          error:
            'Wali kelas hanya dapat mencatat bayar tunai per santri kelasnya atau memakai fitur Bayar via PIN Santri',
        })
      }
      const stu = memoryStore.students.get(parsed.data.studentId)
      const allowed = getAllowedClassIdsForUser(ctx.user)
      if (!stu || (allowed !== null && !allowed.has(stu.classId))) {
        return reply.code(403).send({ error: 'Santri bukan bagian dari kelas tugas Anda' })
      }
    }

    try {
      const { journal, contribution } = contributeToCollectiveFund(memoryStore, {
        fundId: id,
        source: parsed.data.source,
        studentId: parsed.data.studentId,
        amountRupiah: BigInt(parsed.data.amountRupiah),
        note: parsed.data.note,
        actorUserId: ctx.user.id,
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'COLLECTIVE_CONTRIBUTION',
        targetType: 'COLLECTIVE_FUND',
        targetId: id,
        terminal: getClientTerminal(req),
        reason: parsed.data.note,
        metadataJson: {
          journalId: journal.id,
          amountRupiah: parsed.data.amountRupiah,
          studentId: parsed.data.studentId ?? null,
        },
      })

      return {
        journalId: journal.id,
        contribution: { ...contribution, amountRupiah: Number(contribution.amountRupiah) },
      }
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : 'Setoran kolektif gagal' })
    }
  })

  // === Penarikan Dana Dompet Kegiatan (Ustadz -> Keuangan -> Panitia = SELESAI tanpa SPJ) ===
  api.post('/collective-funds/:id/withdrawals', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['WALI_KELAS', 'ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const fund = memoryStore.collectiveFunds.get(id)
    if (!fund) return reply.code(404).send({ error: 'Dompet kolektif tidak ditemukan' })

    const allowed = getAllowedClassIdsForUser(ctx.user)
    if (ctx.user.role === 'WALI_KELAS' && fund.targetClassId && allowed && !allowed.has(fund.targetClassId)) {
      return reply.code(403).send({ error: 'Anda tidak memiliki akses ke dompet kelas ini' })
    }

    const parsed = requestCollectiveWithdrawalSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Input pengajuan penarikan tidak valid' })
    }

    try {
      let rec = requestCollectiveWithdrawal(memoryStore, {
        fundId: id,
        channel: parsed.data.channel,
        amountRupiah: BigInt(parsed.data.amountRupiah),
        recipientName: parsed.data.recipientName,
        note: parsed.data.note,
        requestedByUserId: ctx.user.id,
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'COLLECTIVE_WITHDRAWAL_REQUESTED',
        targetType: 'COLLECTIVE_WITHDRAWAL',
        targetId: rec.id,
        terminal: getClientTerminal(req),
        reason: `${parsed.data.recipientName}: ${parsed.data.note}`,
        metadataJson: {
          fundId: id,
          amountRupiah: parsed.data.amountRupiah,
          channel: parsed.data.channel,
        },
      })

      const isFinance = ctx.user.role === 'ADMIN_KEUANGAN' || ctx.user.role === 'STAF_KEUANGAN'
      if (isFinance && parsed.data.disburseImmediately) {
        rec = approveCollectiveWithdrawal(memoryStore, {
          fundId: id,
          withdrawalId: rec.id,
          approvedByUserId: ctx.user.id,
        })
        memoryStore.appendAudit({
          actorUserId: ctx.user.id,
          actorUsername: ctx.user.username,
          actorRole: ctx.user.role,
          action: 'COLLECTIVE_WITHDRAWAL_DISBURSED',
          targetType: 'COLLECTIVE_WITHDRAWAL',
          targetId: rec.id,
          terminal: getClientTerminal(req),
          reason: `Pencairan langsung oleh keuangan (${rec.withdrawalNo})`,
          metadataJson: { fundId: id, journalId: rec.journalId },
        })
      }

      return { withdrawal: { ...rec, amountRupiah: Number(rec.amountRupiah) } }
    } catch (e) {
      return reply
        .code(400)
        .send({ error: e instanceof Error ? e.message : 'Gagal mengajukan penarikan dana' })
    }
  })

  api.post('/collective-funds/:id/withdrawals/:wid/approve', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const { id, wid } = req.params as { id: string; wid: string }
    try {
      const updated = approveCollectiveWithdrawal(memoryStore, {
        fundId: id,
        withdrawalId: wid,
        approvedByUserId: ctx.user.id,
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'COLLECTIVE_WITHDRAWAL_DISBURSED',
        targetType: 'COLLECTIVE_WITHDRAWAL',
        targetId: updated.id,
        terminal: getClientTerminal(req),
        reason: `Dana kegiatan dicairkan oleh keuangan (${updated.withdrawalNo})`,
        metadataJson: {
          fundId: id,
          amountRupiah: Number(updated.amountRupiah),
          journalId: updated.journalId,
        },
      })

      return { withdrawal: { ...updated, amountRupiah: Number(updated.amountRupiah) } }
    } catch (e) {
      return reply
        .code(400)
        .send({ error: e instanceof Error ? e.message : 'Gagal mencairkan dana kegiatan' })
    }
  })

  api.post('/collective-funds/:id/withdrawals/:wid/complete', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['WALI_KELAS', 'ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const { id, wid } = req.params as { id: string; wid: string }
    const fund = memoryStore.collectiveFunds.get(id)
    if (!fund) return reply.code(404).send({ error: 'Dompet kolektif tidak ditemukan' })
    const allowed = getAllowedClassIdsForUser(ctx.user)
    if (ctx.user.role === 'WALI_KELAS' && fund.targetClassId && allowed && !allowed.has(fund.targetClassId)) {
      return reply.code(403).send({ error: 'Anda tidak memiliki akses ke dompet kelas ini' })
    }

    try {
      const updated = completeCollectiveWithdrawal(memoryStore, {
        fundId: id,
        withdrawalId: wid,
        completedByUserId: ctx.user.id,
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'COLLECTIVE_WITHDRAWAL_COMPLETED',
        targetType: 'COLLECTIVE_WITHDRAWAL',
        targetId: updated.id,
        terminal: getClientTerminal(req),
        reason: `Uang diserahkan ke panitia (${updated.recipientName}) — selesai tanpa SPJ`,
        metadataJson: { fundId: id },
      })

      return { withdrawal: { ...updated, amountRupiah: Number(updated.amountRupiah) } }
    } catch (e) {
      return reply
        .code(400)
        .send({ error: e instanceof Error ? e.message : 'Gagal menyelesaikan serah terima ke panitia' })
    }
  })

  api.post('/collective-funds/:id/withdrawals/:wid/reject', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const { id, wid } = req.params as { id: string; wid: string }
    const parsed = rejectCollectiveWithdrawalSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Alasan penolakan wajib diisi' })
    }

    try {
      const updated = rejectCollectiveWithdrawal(memoryStore, {
        fundId: id,
        withdrawalId: wid,
        rejectedByUserId: ctx.user.id,
        reason: parsed.data.reason,
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'COLLECTIVE_WITHDRAWAL_REJECTED',
        targetType: 'COLLECTIVE_WITHDRAWAL',
        targetId: updated.id,
        terminal: getClientTerminal(req),
        reason: parsed.data.reason,
        metadataJson: { fundId: id },
      })

      return { withdrawal: { ...updated, amountRupiah: Number(updated.amountRupiah) } }
    } catch (e) {
      return reply
        .code(400)
        .send({ error: e instanceof Error ? e.message : 'Gagal menolak penarikan dana' })
    }
  })

  api.post('/collective-funds/:id/advance', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const parsed = collectiveAdvanceSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input uang muka kegiatan tidak valid' })
    }

    try {
      const { journal } = disburseCollectiveAdvance(memoryStore, {
        fundId: id,
        channel: parsed.data.channel,
        amountRupiah: BigInt(parsed.data.amountRupiah),
        note: parsed.data.note,
        actorUserId: ctx.user.id,
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'COLLECTIVE_ADVANCE_DISBURSED',
        targetType: 'COLLECTIVE_FUND',
        targetId: id,
        terminal: getClientTerminal(req),
        reason: parsed.data.note,
        metadataJson: { journalId: journal.id, amountRupiah: parsed.data.amountRupiah },
      })

      return { journalId: journal.id }
    } catch (e) {
      return reply
        .code(400)
        .send({ error: e instanceof Error ? e.message : 'Pencairan uang muka gagal' })
    }
  })

  api.post('/collective-funds/:id/settle', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const parsed = collectiveSettleSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input pertanggungjawaban SPJ tidak valid' })
    }

    try {
      const { journal } = settleCollectiveExpense(memoryStore, {
        fundId: id,
        amountRupiah: BigInt(parsed.data.amountRupiah),
        note: parsed.data.note,
        actorUserId: ctx.user.id,
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'COLLECTIVE_EXPENSE_SETTLED',
        targetType: 'COLLECTIVE_FUND',
        targetId: id,
        terminal: getClientTerminal(req),
        reason: parsed.data.note,
        metadataJson: { journalId: journal.id, amountRupiah: parsed.data.amountRupiah },
      })

      return { journalId: journal.id }
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : 'Penyelesaian SPJ gagal' })
    }
  })
}
