import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { memoryStore } from '@pondok/db'
import {
  enqueueWhatsappMessage,
  getStudentDailySpentWib,
  payStudentBill,
  postJournal,
} from '@pondok/domain'
import {
  formatRupiah,
  guardianDailyLimitSchema,
  guardianToggleLockSchema,
  guardianTopupTransferSchema,
} from '@pondok/shared'
import { getClientTerminal, requireRoles } from '../plugins/auth'

function isPaymentSimulatorEnabled(): boolean {
  const flag = process.env.PAYMENT_SIMULATOR_ENABLED?.trim().toLowerCase()
  if (flag === 'false' || flag === '0') return false
  if (flag === 'true' || flag === '1') return true
  return process.env.NODE_ENV !== 'production'
}

export async function registerGuardianRoutes(api: FastifyInstance) {
  api.get('/guardian/portal', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['WALI_SANTRI', 'ADMIN_KEUANGAN', 'PIMPINAN'])
    if (!ctx) return

    const query = (req.query as { guardianId?: string } | undefined) ?? {}
    let targetGuardianId = ctx.user.guardianId ?? null

    if (ctx.user.role === 'ADMIN_KEUANGAN' || ctx.user.role === 'PIMPINAN') {
      if (query.guardianId && memoryStore.guardians.has(query.guardianId)) {
        targetGuardianId = query.guardianId
      } else if (!targetGuardianId) {
        const firstGuardian = Array.from(memoryStore.guardians.values())[0]
        targetGuardianId = firstGuardian?.id ?? null
      }
    }

    const guardiansList =
      ctx.user.role === 'ADMIN_KEUANGAN' || ctx.user.role === 'PIMPINAN'
        ? Array.from(memoryStore.guardians.values()).map((g) => ({
            id: g.id,
            fullName: g.fullName,
            whatsappNumber: g.whatsappNumber,
          }))
        : []

    if (!targetGuardianId) {
      return {
        guardian: null,
        guardiansList,
        children: [],
        simulatorEnabled: isPaymentSimulatorEnabled(),
        policyCapRupiah: 500_000,
      }
    }

    const guardian = memoryStore.guardians.get(targetGuardianId)
    if (!guardian) {
      return reply.code(404).send({ error: 'Data wali santri tidak ditemukan' })
    }

    const children = Array.from(memoryStore.students.values())
      .filter((s) => s.guardianId === guardian.id)
      .map((s) => {
        const cls = memoryStore.classes.get(s.classId)
        const acc = memoryStore.ledgerAccounts.get(s.ledgerAccountId)
        const spentToday = getStudentDailySpentWib(memoryStore, s.id)
        const remainingLimit = s.dailyLimitRupiah > spentToday ? s.dailyLimitRupiah - spentToday : 0n
        const pinRec = memoryStore.studentPins.get(s.id)

        const biometrics = Array.from(memoryStore.studentBiometrics.values())
          .filter((b) => b.studentId === s.id && b.status === 'AKTIF')
          .map((b) => ({
            id: b.id,
            method: b.method,
            label: b.label,
            isLocked: b.isLocked,
          }))

        const recentTransactions = Array.from(memoryStore.umkmTransactions.values())
          .filter((t) => t.studentId === s.id)
          .reverse()
          .slice(0, 20)
          .map((t) => ({
            id: t.id,
            receiptNo: t.receiptNo,
            umkmName: memoryStore.umkmMerchants.get(t.umkmId)?.name ?? '-',
            amountRupiah: Number(t.amountRupiah),
            status: t.status,
            createdAt: t.createdAt,
          }))

        const recentTopups = Array.from(memoryStore.topups.values())
          .filter((t) => t.studentId === s.id)
          .reverse()
          .slice(0, 15)
          .map((t) => ({
            id: t.id,
            type: t.type,
            amountRupiah: Number(t.amountRupiah),
            uniqueCode: t.uniqueCode,
            totalTransferRupiah: Number(t.totalTransferRupiah),
            status: t.status,
            proofNote: t.proofNote,
            receiptNo: t.receiptNo,
            createdAt: t.createdAt,
            verifiedAt: t.verifiedAt,
          }))

        const collectiveFunds = Array.from(memoryStore.collectiveFunds.values())
          .filter((f) => f.targetClassId === null || f.targetClassId === s.classId)
          .map((f) => {
            const paidTotal = memoryStore.collectiveContributions
              .filter((c) => c.fundId === f.id && c.studentId === s.id)
              .reduce((sum, c) => sum + Number(c.amountRupiah), 0)
            return {
              id: f.id,
              name: f.name,
              description: f.description,
              targetAmountPerStudentRupiah: Number(f.targetAmountPerStudentRupiah),
              paidTotalRupiah: paidTotal,
              paid: paidTotal > 0,
            }
          })

        const bills = Array.from(memoryStore.studentBills.values())
          .filter((b) => b.studentId === s.id && b.status !== 'DIBATALKAN')
          .reverse()
          .map((b) => ({
            id: b.id,
            billNo: b.billNo,
            category: b.category,
            title: b.title,
            periodLabel: b.periodLabel,
            amountRupiah: Number(b.amountRupiah),
            dueDate: b.dueDate,
            status: b.status,
            paymentChannel: b.paymentChannel,
            paidAt: b.paidAt,
          }))

        return {
          id: s.id,
          nis: s.nis,
          fullName: s.fullName,
          className: cls?.name ?? '-',
          photoUrl: s.photoUrl,
          status: s.status,
          vaNumber: s.vaNumber,
          balanceRupiah: Number(acc?.balanceRupiah ?? 0n),
          dailyLimitRupiah: Number(s.dailyLimitRupiah),
          spentTodayRupiah: Number(spentToday),
          remainingDailyLimitRupiah: Number(remainingLimit),
          pinStatus: !pinRec ? 'BELUM_ADA' : pinRec.isLocked ? 'TERKUNCI' : 'AKTIF',
          biometrics,
          recentTransactions,
          recentTopups,
          collectiveFunds,
          bills,
        }
      })

    return {
      guardian: {
        id: guardian.id,
        fullName: guardian.fullName,
        whatsappNumber: guardian.whatsappNumber,
      },
      guardiansList,
      children,
      simulatorEnabled: isPaymentSimulatorEnabled(),
      policyCapRupiah: Number(memoryStore.policy.guardianMaxDailyLimitRupiah),
    }
  })

  api.post('/guardian/topup-transfer', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['WALI_SANTRI', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const parsed = guardianTopupTransferSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Input top-up transfer tidak valid' })
    }

    const student = memoryStore.students.get(parsed.data.studentId)
    if (!student) return reply.code(404).send({ error: 'Santri tidak ditemukan' })
    if (student.status !== 'AKTIF') {
      return reply.code(400).send({ error: `Santri berstatus ${student.status}, top-up ditolak` })
    }

    if (ctx.user.role === 'WALI_SANTRI' && student.guardianId !== ctx.user.guardianId) {
      return reply
        .code(403)
        .send({ error: 'Akses ditolak: Anda hanya dapat mengisi saldo anak Anda sendiri' })
    }

    const existing = Array.from(memoryStore.topups.values()).find(
      (t) => t.idempotencyKey === parsed.data.idempotencyKey,
    )
    if (existing) {
      return {
        topup: {
          ...existing,
          amountRupiah: Number(existing.amountRupiah),
          totalTransferRupiah: Number(existing.totalTransferRupiah),
        },
        vaNumber: student.vaNumber,
        deduplicated: true,
      }
    }

    const amountBig = BigInt(parsed.data.amountRupiah)
    const uniqueCode = crypto.randomInt(100, 999)
    const totalTransferRupiah = amountBig + BigInt(uniqueCode)
    const now = new Date().toISOString()
    const topupId = `top_${crypto.randomUUID()}`

    const rec = {
      id: topupId,
      idempotencyKey: parsed.data.idempotencyKey,
      studentId: student.id,
      type: 'TRANSFER_VA' as const,
      amountRupiah: amountBig,
      uniqueCode,
      totalTransferRupiah,
      status: 'MENUNGGU' as const,
      bankAccountId: 'acc_bank_bsi',
      bankMutationRef: null,
      proofNote:
        parsed.data.note?.trim() ||
        `Transfer VA ${parsed.data.bankCode} oleh Wali (${student.vaNumber})`,
      rejectionReason: null,
      requiresMakerChecker: amountBig > memoryStore.policy.topupMakerCheckerThresholdRupiah,
      createdByUserId: ctx.user.id,
      checkedByUserId: null,
      journalId: null,
      receiptNo: null,
      createdAt: now,
      verifiedAt: null,
    }
    memoryStore.topups.set(rec.id, rec)

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'GUARDIAN_CREATE_VA_TOPUP',
      targetType: 'TOPUP',
      targetId: rec.id,
      terminal: getClientTerminal(req),
      reason: `Instruksi transfer VA oleh wali untuk ${student.fullName}`,
      metadataJson: {
        studentId: student.id,
        bankCode: parsed.data.bankCode,
        amountRupiah: parsed.data.amountRupiah,
      },
    })

    return {
      topup: {
        ...rec,
        amountRupiah: Number(rec.amountRupiah),
        totalTransferRupiah: Number(rec.totalTransferRupiah),
      },
      vaNumber: student.vaNumber,
      bankCode: parsed.data.bankCode,
    }
  })

  api.post('/guardian/topup-transfer/:id/simulate-paid', async (req, reply) => {
    if (!isPaymentSimulatorEnabled()) {
      return reply
        .code(403)
        .send({ error: 'Simulator transfer dinonaktifkan di mode produksi (PAYMENT_SIMULATOR_ENABLED=false)' })
    }

    const ctx = await requireRoles(req, reply, ['WALI_SANTRI', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const topup = memoryStore.topups.get(id)
    if (!topup) return reply.code(404).send({ error: 'Pengajuan transfer tidak ditemukan' })
    if (topup.status !== 'MENUNGGU') {
      return reply.code(409).send({ error: `Pengajuan transfer sudah berstatus ${topup.status}` })
    }

    const student = memoryStore.students.get(topup.studentId)
    if (!student) return reply.code(404).send({ error: 'Santri tidak ditemukan' })
    if (ctx.user.role === 'WALI_SANTRI' && student.guardianId !== ctx.user.guardianId) {
      return reply.code(403).send({ error: 'Akses ditolak: santri bukan tanggungan akun wali ini' })
    }

    const providerRef = `SIM_ORTU_${Date.now()}_${crypto.randomInt(1000, 9999)}`
    const now = new Date().toISOString()

    const { journal } = postJournal(memoryStore, {
      idempotencyKey: `jrn_va_sim_${topup.id}`,
      referenceType: 'TOPUP_TRANSFER_VA',
      referenceId: topup.id,
      description: `Simulasi Pembayaran VA (${student.vaNumber}) — ${student.fullName}`,
      createdByUserId: 'usr_system_bank_api',
      approvedByUserId: 'usr_system_bank_api',
      entries: [
        { accountId: 'acc_bank_bsi', direction: 'DEBIT', amountRupiah: topup.amountRupiah },
        { accountId: student.ledgerAccountId, direction: 'KREDIT', amountRupiah: topup.amountRupiah },
      ],
    })

    const receiptNo = `VA-${now.slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(100000, 999999)}`
    topup.status = 'TERVERIFIKASI'
    topup.bankMutationRef = `BSI-${providerRef}`
    topup.checkedByUserId = 'usr_system_bank_api'
    topup.journalId = journal.id
    topup.receiptNo = receiptNo
    topup.verifiedAt = now

    const eventId = `wh_${crypto.randomUUID()}`
    memoryStore.bankWebhookEvents.set(eventId, {
      id: eventId,
      providerRef,
      vaNumber: student.vaNumber,
      bankCode: 'BSI',
      amountRupiah: topup.amountRupiah,
      status: 'SETTLEMENT',
      topupId: topup.id,
      processedAt: now,
    })

    const studentAccAfter = memoryStore.ledgerAccounts.get(student.ledgerAccountId)
    const balanceAfterRupiah = studentAccAfter?.balanceRupiah ?? 0n

    enqueueWhatsappMessage(memoryStore, {
      studentId: student.id,
      eventType: 'TOPUP_VA_MASUK',
      messageText: `[Pondok TRX] Assalamu'alaikum, dana top-up VA sebesar ${formatRupiah(topup.amountRupiah)} untuk ananda ${student.fullName} telah masuk. Saldo saat ini: ${formatRupiah(balanceAfterRupiah)}.`,
    })

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'GUARDIAN_SIMULATE_VA_SETTLEMENT',
      targetType: 'TOPUP',
      targetId: topup.id,
      terminal: getClientTerminal(req),
      reason: 'Simulasi konfirmasi pembayaran VA dari Portal Orang Tua',
      metadataJson: {
        providerRef,
        journalId: journal.id,
      },
    })

    return {
      status: 'ok',
      topupId: topup.id,
      journalId: journal.id,
      balanceAfterRupiah: Number(balanceAfterRupiah),
    }
  })

  api.patch('/guardian/students/:studentId/daily-limit', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['WALI_SANTRI', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const { studentId } = req.params as { studentId: string }
    const student = memoryStore.students.get(studentId)
    if (!student) return reply.code(404).send({ error: 'Santri tidak ditemukan' })

    if (ctx.user.role === 'WALI_SANTRI' && student.guardianId !== ctx.user.guardianId) {
      return reply
        .code(403)
        .send({ error: 'Akses ditolak: Anda hanya dapat mengubah batas harian anak Anda' })
    }

    const maxCap = Number(memoryStore.policy.guardianMaxDailyLimitRupiah)
    const parsed = guardianDailyLimitSchema.safeParse(req.body)
    if (!parsed.success || parsed.data.dailyLimitRupiah > maxCap) {
      return reply.code(400).send({
        error: `Batas jajan harian harus antara Rp 5.000 sampai ${formatRupiah(maxCap)}`,
      })
    }

    const oldLimit = Number(student.dailyLimitRupiah)
    student.dailyLimitRupiah = BigInt(parsed.data.dailyLimitRupiah)

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'GUARDIAN_UPDATE_DAILY_LIMIT',
      targetType: 'STUDENT',
      targetId: student.id,
      terminal: getClientTerminal(req),
      reason: `Wali mengubah batas jajan harian dari ${formatRupiah(oldLimit)} menjadi ${formatRupiah(parsed.data.dailyLimitRupiah)}`,
      metadataJson: {
        oldLimit,
        newLimit: parsed.data.dailyLimitRupiah,
      },
    })

    return {
      studentId: student.id,
      dailyLimitRupiah: Number(student.dailyLimitRupiah),
    }
  })

  api.post('/guardian/students/:studentId/toggle-biometric-lock', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['WALI_SANTRI', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const { studentId } = req.params as { studentId: string }
    const student = memoryStore.students.get(studentId)
    if (!student) return reply.code(404).send({ error: 'Santri tidak ditemukan' })

    if (ctx.user.role === 'WALI_SANTRI' && student.guardianId !== ctx.user.guardianId) {
      return reply
        .code(403)
        .send({ error: 'Akses ditolak: Anda hanya dapat mengunci kartu/biometrik anak Anda' })
    }

    const parsed = guardianToggleLockSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input kunci biometrik/kartu tidak valid' })
    }

    let updatedCount = 0
    for (const bio of memoryStore.studentBiometrics.values()) {
      if (bio.studentId === student.id && bio.status === 'AKTIF') {
        bio.isLocked = parsed.data.locked
        if (!parsed.data.locked) bio.failedAttempts = 0
        updatedCount += 1
      }
    }

    if (updatedCount === 0) {
      return reply
        .code(400)
        .send({ error: 'Santri belum memiliki kartu RFID atau sidik jari biometrik yang aktif' })
    }

    enqueueWhatsappMessage(memoryStore, {
      studentId: student.id,
      eventType: parsed.data.locked ? 'KARTU_DIBEKUKAN_WALI' : 'KARTU_DIAKTIFKAN_WALI',
      messageText: parsed.data.locked
        ? `[Pondok TRX] Kartu/Biometrik ${student.fullName} dibekukan sementara oleh Wali Santri. PIN 4-digit tetap dapat dipakai atau hubungi pondok.`
        : `[Pondok TRX] Kartu/Biometrik ${student.fullName} diaktifkan kembali oleh Wali Santri.`,
    })

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: parsed.data.locked ? 'GUARDIAN_LOCK_BIOMETRIC' : 'GUARDIAN_UNLOCK_BIOMETRIC',
      targetType: 'STUDENT',
      targetId: student.id,
      terminal: getClientTerminal(req),
      reason:
        parsed.data.reason?.trim() ||
        (parsed.data.locked
          ? 'Kartu/biometrik dibekukan oleh wali santri'
          : 'Kartu/biometrik dibuka kembali oleh wali santri'),
      metadataJson: { updatedCount },
    })

    return { status: 'ok', locked: parsed.data.locked, updatedCount }
  })

  api.post('/guardian/bills/:billId/pay', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['WALI_SANTRI', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const { billId } = req.params as { billId: string }
    const bill = memoryStore.studentBills.get(billId)
    if (!bill) return reply.code(404).send({ error: 'Tagihan tidak ditemukan' })

    const student = memoryStore.students.get(bill.studentId)
    if (!student) return reply.code(404).send({ error: 'Santri pemilik tagihan tidak ditemukan' })

    if (ctx.user.role === 'WALI_SANTRI' && student.guardianId !== ctx.user.guardianId) {
      return reply
        .code(403)
        .send({ error: 'Akses ditolak: Anda hanya dapat membayar tagihan anak Anda sendiri' })
    }

    try {
      const { bill: updated, journalId } = payStudentBill(memoryStore, {
        billId: bill.id,
        channel: 'DOMPET_SANTRI',
        paidByUserId: ctx.user.id,
        note: 'Dibayar oleh Wali Santri dari Portal Orang Tua',
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'GUARDIAN_PAY_BILL',
        targetType: 'STUDENT_BILL',
        targetId: updated.id,
        terminal: getClientTerminal(req),
        reason: `Wali melunasi tagihan ${updated.billNo} dari saldo dompet ${student.fullName}`,
        metadataJson: {
          billNo: updated.billNo,
          amountRupiah: Number(updated.amountRupiah),
          journalId,
        },
      })

      return {
        bill: { ...updated, amountRupiah: Number(updated.amountRupiah) },
        journalId,
      }
    } catch (e) {
      return reply.code(400).send({
        error: e instanceof Error ? e.message : 'Gagal membayar tagihan santri',
      })
    }
  })
}
