import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { memoryStore } from '@pondok/db'
import {
  enqueueWhatsappMessage,
  parseBankMutationCsv,
  postJournal,
  processBankVaWebhook,
  signBankWebhookPayload,
  verifyBankWebhookSignature,
} from '@pondok/domain'
import {
  bankVaWebhookSchema,
  createTopupSchema,
  csvImportSchema,
  formatRupiah,
  rejectTopupSchema,
  simulateVaTopupSchema,
  verifyTopupSchema,
} from '@pondok/shared'
import {
  getAllowedClassIdsForUser,
  getClientTerminal,
  requireRoles,
} from '../plugins/auth'

function isPaymentSimulatorEnabled(): boolean {
  const flag = process.env.PAYMENT_SIMULATOR_ENABLED?.trim().toLowerCase()
  if (flag === 'false' || flag === '0') return false
  if (flag === 'true' || flag === '1') return true
  return process.env.NODE_ENV !== 'production'
}

function generateUniqueCode(): number {
  return crypto.randomInt(100, 999)
}

function formatReceiptNo(): string {
  const num = crypto.randomInt(100000, 999999)
  return `KW-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${num}`
}

export async function registerTopupRoutes(api: FastifyInstance) {
  api.get('/topups', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'PIMPINAN',
    ])
    if (!ctx) return

    const allowed = getAllowedClassIdsForUser(ctx.user)
    const list = Array.from(memoryStore.topups.values())
      .filter((t) => {
        if (allowed === null) return true
        const student = memoryStore.students.get(t.studentId)
        return student ? allowed.has(student.classId) : false
      })
      .reverse()
      .map((t) => {
        const student = memoryStore.students.get(t.studentId)
        const cls = student ? memoryStore.classes.get(student.classId) : null
        const creator = memoryStore.users.get(t.createdByUserId)
        const checker = t.checkedByUserId ? memoryStore.users.get(t.checkedByUserId) : null
        return {
          ...t,
          amountRupiah: Number(t.amountRupiah),
          totalTransferRupiah: Number(t.totalTransferRupiah),
          studentName: student?.fullName ?? '-',
          studentNis: student?.nis ?? '-',
          studentVaNumber: student?.vaNumber ?? '-',
          className: cls?.name ?? '-',
          createdByName: creator?.fullName ?? t.createdByUserId,
          checkedByName: checker?.fullName ?? null,
        }
      })

    const bankMutations = Array.from(memoryStore.bankMutations.values())
      .reverse()
      .map((m) => ({
        ...m,
        amountRupiah: Number(m.amountRupiah),
      }))

    return { topups: list, bankMutations }
  })

  api.post('/topups', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const parsed = createTopupSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input top-up tidak valid', details: parsed.error.flatten() })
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
        deduplicated: true,
      }
    }

    const student = memoryStore.students.get(parsed.data.studentId)
    if (!student) return reply.code(404).send({ error: 'Santri tidak ditemukan' })
    if (student.status !== 'AKTIF') {
      return reply.code(400).send({ error: `Santri berstatus ${student.status}, top-up ditolak` })
    }

    const allowed = getAllowedClassIdsForUser(ctx.user)
    if (allowed !== null && !allowed.has(student.classId)) {
      return reply
        .code(403)
        .send({ error: 'Staf keuangan hanya dapat melayani kelas yang ditugaskan' })
    }

    const amountBig = BigInt(parsed.data.amountRupiah)
    const threshold = memoryStore.policy.topupMakerCheckerThresholdRupiah
    const requiresMakerChecker = amountBig > threshold
    const now = new Date().toISOString()
    const topupId = `top_${crypto.randomUUID()}`

    if (parsed.data.type === 'TUNAI') {
      const canAutoVerify = !requiresMakerChecker
      let journalId: string | null = null
      let receiptNo: string | null = null

      if (canAutoVerify) {
        const { journal } = postJournal(memoryStore, {
          idempotencyKey: `jrn_topup_${parsed.data.idempotencyKey}`,
          referenceType: 'TOPUP_TUNAI',
          referenceId: topupId,
          description: `Top-up tunai ${student.fullName} (${student.nis})`,
          createdByUserId: ctx.user.id,
          entries: [
            { accountId: 'acc_kas_pondok', direction: 'DEBIT', amountRupiah: amountBig },
            { accountId: student.ledgerAccountId, direction: 'KREDIT', amountRupiah: amountBig },
          ],
        })
        journalId = journal.id
        receiptNo = formatReceiptNo()
        const acc = memoryStore.ledgerAccounts.get(student.ledgerAccountId)
        enqueueWhatsappMessage(memoryStore, {
          studentId: student.id,
          eventType: 'TOPUP_TUNAI_MASUK',
          messageText: `[Pondok TRX] Assalamu'alaikum, top-up tunai loket untuk ananda ${student.fullName} sebesar ${formatRupiah(amountBig)} telah diterima. Saldo saat ini: ${formatRupiah(acc?.balanceRupiah ?? 0n)}. Kwitansi: ${receiptNo}.`,
        })
      }

      const record = {
        id: topupId,
        idempotencyKey: parsed.data.idempotencyKey,
        studentId: student.id,
        type: 'TUNAI' as const,
        amountRupiah: amountBig,
        uniqueCode: 0,
        totalTransferRupiah: amountBig,
        status: canAutoVerify ? ('TERVERIFIKASI' as const) : ('MENUNGGU' as const),
        bankAccountId: null,
        bankMutationRef: null,
        proofNote: parsed.data.proofNote ?? null,
        rejectionReason: null,
        requiresMakerChecker,
        createdByUserId: ctx.user.id,
        checkedByUserId: canAutoVerify ? ctx.user.id : null,
        journalId,
        receiptNo,
        createdAt: now,
        verifiedAt: canAutoVerify ? now : null,
      }
      memoryStore.topups.set(record.id, record)

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: canAutoVerify ? 'TOPUP_CASH_VERIFIED' : 'TOPUP_CASH_PENDING_CHECKER',
        targetType: 'TOPUP',
        targetId: record.id,
        terminal: getClientTerminal(req),
        reason: canAutoVerify
          ? 'Top-up tunai loket terverifikasi'
          : 'Melebihi ambang maker-checker, menunggu persetujuan kedua',
        metadataJson: { studentId: student.id, amountRupiah: parsed.data.amountRupiah, receiptNo },
      })

      return {
        topup: {
          ...record,
          amountRupiah: Number(record.amountRupiah),
          totalTransferRupiah: Number(record.totalTransferRupiah),
        },
      }
    }

    // Top-up Transfer: kode unik 3 digit agar tidak salah pencocokan mutasi bank
    const uniqueCode = generateUniqueCode()
    const totalTransferBig = amountBig + BigInt(uniqueCode)
    const bankAccountId = parsed.data.bankAccountId || 'acc_bank_bsi'

    const record = {
      id: topupId,
      idempotencyKey: parsed.data.idempotencyKey,
      studentId: student.id,
      type: 'TRANSFER' as const,
      amountRupiah: amountBig,
      uniqueCode,
      totalTransferRupiah: totalTransferBig,
      status: 'MENUNGGU' as const,
      bankAccountId,
      bankMutationRef: null,
      proofNote: parsed.data.proofNote ?? null,
      rejectionReason: null,
      requiresMakerChecker,
      createdByUserId: ctx.user.id,
      checkedByUserId: null,
      journalId: null,
      receiptNo: null,
      createdAt: now,
      verifiedAt: null,
    }
    memoryStore.topups.set(record.id, record)

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'TOPUP_TRANSFER_CREATED',
      targetType: 'TOPUP',
      targetId: record.id,
      terminal: getClientTerminal(req),
      reason: 'Permintaan top-up transfer dengan kode unik',
      metadataJson: {
        studentId: student.id,
        amountRupiah: Number(amountBig),
        uniqueCode,
        totalTransferRupiah: Number(totalTransferBig),
      },
    })

    return {
      topup: {
        ...record,
        amountRupiah: Number(record.amountRupiah),
        totalTransferRupiah: Number(record.totalTransferRupiah),
      },
    }
  })

  api.post('/topups/:id/verify', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const topup = memoryStore.topups.get(id)
    if (!topup) return reply.code(404).send({ error: 'Top-up tidak ditemukan' })
    if (topup.status !== 'MENUNGGU') {
      return reply.code(409).send({ error: `Top-up sudah berstatus ${topup.status}` })
    }

    if (topup.requiresMakerChecker && topup.createdByUserId === ctx.user.id) {
      return reply.code(403).send({
        error: 'Top-up di atas ambang wajib diverifikasi oleh staf kedua / admin keuangan (maker-checker)',
      })
    }

    const parsed = verifyTopupSchema.safeParse(req.body ?? {})
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input verifikasi tidak valid' })
    }

    if (topup.type === 'TRANSFER' && !parsed.data.bankMutationRef && !topup.bankMutationRef) {
      return reply
        .code(400)
        .send({ error: 'Referensi mutasi bank wajib diisi untuk verifikasi transfer' })
    }

    const student = memoryStore.students.get(topup.studentId)
    if (!student) return reply.code(404).send({ error: 'Santri tidak ditemukan' })

    const sourceAccountId =
      topup.type === 'TUNAI' ? 'acc_kas_pondok' : (topup.bankAccountId ?? 'acc_bank_bsi')
    // Catatan akuntansi: untuk transfer, saldo penuh transfer (termasuk kode unik) atau nominal top-up masuk dompet santri.
    // Di sini dompet santri dikredit sesuai nominal transfer yang masuk agar Aturan Emas (Bank == Dompet Santri) 100% seimbang!
    const creditAmount = topup.totalTransferRupiah

    const { journal } = postJournal(memoryStore, {
      idempotencyKey: `jrn_topup_${topup.idempotencyKey}`,
      referenceType: topup.type === 'TUNAI' ? 'TOPUP_TUNAI' : 'TOPUP_TRANSFER',
      referenceId: topup.id,
      description: `Verifikasi top-up ${topup.type.toLowerCase()} ${student.fullName} (${student.nis})`,
      createdByUserId: topup.createdByUserId,
      approvedByUserId: ctx.user.id,
      entries: [
        { accountId: sourceAccountId, direction: 'DEBIT', amountRupiah: creditAmount },
        { accountId: student.ledgerAccountId, direction: 'KREDIT', amountRupiah: creditAmount },
      ],
    })

    const now = new Date().toISOString()
    topup.status = 'TERVERIFIKASI'
    topup.checkedByUserId = ctx.user.id
    topup.journalId = journal.id
    topup.receiptNo = formatReceiptNo()
    topup.verifiedAt = now
    if (parsed.data.bankMutationRef) {
      topup.bankMutationRef = parsed.data.bankMutationRef
    }

    const accAfter = memoryStore.ledgerAccounts.get(student.ledgerAccountId)
    enqueueWhatsappMessage(memoryStore, {
      studentId: student.id,
      eventType: 'TOPUP_TERVERIFIKASI',
      messageText: `[Pondok TRX] Assalamu'alaikum, top-up ${topup.type} ananda ${student.fullName} sebesar ${formatRupiah(creditAmount)} telah diverifikasi. Saldo saat ini: ${formatRupiah(accAfter?.balanceRupiah ?? 0n)}. Kwitansi: ${topup.receiptNo}.`,
    })

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'TOPUP_VERIFIED',
      targetType: 'TOPUP',
      targetId: topup.id,
      terminal: getClientTerminal(req),
      reason: parsed.data.note ?? 'Verifikasi top-up selesai',
      metadataJson: {
        receiptNo: topup.receiptNo,
        journalId: journal.id,
        bankMutationRef: topup.bankMutationRef,
      },
    })

    return {
      topup: {
        ...topup,
        amountRupiah: Number(topup.amountRupiah),
        totalTransferRupiah: Number(topup.totalTransferRupiah),
      },
    }
  })

  api.post('/topups/:id/reject', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const topup = memoryStore.topups.get(id)
    if (!topup) return reply.code(404).send({ error: 'Top-up tidak ditemukan' })
    if (topup.status !== 'MENUNGGU') {
      return reply.code(409).send({ error: `Top-up sudah berstatus ${topup.status}` })
    }

    const parsed = rejectTopupSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Alasan penolakan wajib diisi' })
    }

    topup.status = 'DITOLAK'
    topup.checkedByUserId = ctx.user.id
    topup.rejectionReason = parsed.data.reason
    topup.verifiedAt = new Date().toISOString()

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'TOPUP_REJECTED',
      targetType: 'TOPUP',
      targetId: topup.id,
      terminal: getClientTerminal(req),
      reason: parsed.data.reason,
      metadataJson: {},
    })

    return {
      topup: {
        ...topup,
        amountRupiah: Number(topup.amountRupiah),
        totalTransferRupiah: Number(topup.totalTransferRupiah),
      },
    }
  })

  // Impor mutasi bank CSV untuk pencocokan semi-otomatis terhadap nominal kode unik
  api.post('/topups/bank-mutations/import', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const parsed = csvImportSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Teks CSV mutasi wajib diisi' })
    }

    const { rows, errors } = parseBankMutationCsv(parsed.data.csvText)
    let matchedCount = 0

    for (const row of rows) {
      const pendingMatch = Array.from(memoryStore.topups.values()).find(
        (t) =>
          t.type === 'TRANSFER' &&
          t.status === 'MENUNGGU' &&
          t.totalTransferRupiah === row.amountRupiah &&
          !t.bankMutationRef,
      )

      const mutationId = `mut_${crypto.randomUUID()}`
      memoryStore.bankMutations.set(mutationId, {
        id: mutationId,
        bankAccountId: 'acc_bank_bsi',
        mutationRef: row.mutationRef,
        amountRupiah: row.amountRupiah,
        description: row.description,
        matchedTopupId: pendingMatch?.id ?? null,
        importedAt: new Date().toISOString(),
      })

      if (pendingMatch) {
        pendingMatch.bankMutationRef = row.mutationRef
        matchedCount += 1
      }
    }

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'IMPORT_BANK_MUTATIONS',
      targetType: 'BANK_MUTATION',
      targetId: `mut_batch_${Date.now()}`,
      terminal: getClientTerminal(req),
      reason: `Impor ${rows.length} mutasi bank (${matchedCount} cocok dengan top-up transfer)`,
      metadataJson: { imported: rows.length, matchedCount },
    })

    return { imported: rows.length, matchedCount, errors }
  })

  // Konfigurasi mode simulator API Bank (hanya non-production / saat diaktifkan)
  api.get('/topups/simulator-config', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN', 'PIMPINAN'])
    if (!ctx) return
    return {
      simulatorEnabled: isPaymentSimulatorEnabled(),
      banks: ['BSI', 'BRI', 'MANDIRI'],
    }
  })

  // Simulator Transfer Bank VA (menembak jalur webhook yang sama dengan API Bank nyata)
  api.post('/topups/simulate-va', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    if (!isPaymentSimulatorEnabled()) {
      return reply.code(403).send({ error: 'Mode simulator pembayaran dinonaktifkan di lingkungan produksi' })
    }

    const parsed = simulateVaTopupSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input simulasi VA tidak valid', details: parsed.error.flatten() })
    }

    const student = Array.from(memoryStore.students.values()).find(
      (s) => s.vaNumber === parsed.data.vaNumber,
    )
    if (!student) {
      return reply.code(404).send({ error: `Nomor VA ${parsed.data.vaNumber} tidak ditemukan` })
    }

    const allowed = getAllowedClassIdsForUser(ctx.user)
    if (allowed !== null && !allowed.has(student.classId)) {
      return reply.code(403).send({ error: 'Staf keuangan hanya dapat menyimulasikan kelas tugasnya' })
    }

    const providerRef = `SIM-${parsed.data.bankCode}-${Date.now()}-${crypto.randomInt(100, 999)}`
    const webhookPayload = {
      providerRef,
      vaNumber: parsed.data.vaNumber,
      bankCode: parsed.data.bankCode,
      amountRupiah: parsed.data.amountRupiah,
      status: parsed.data.outcome,
      paidAt: new Date().toISOString(),
      senderNote: parsed.data.senderNote || `Simulasi transfer ${parsed.data.bankCode} VA`,
    }

    const rawBody = JSON.stringify(webhookPayload)
    const signature = signBankWebhookPayload(rawBody)
    if (!verifyBankWebhookSignature(rawBody, signature)) {
      return reply.code(500).send({ error: 'Verifikasi internal signature gagal' })
    }

    try {
      const result = processBankVaWebhook(memoryStore, {
        providerRef: webhookPayload.providerRef,
        vaNumber: webhookPayload.vaNumber,
        bankCode: webhookPayload.bankCode,
        amountRupiah: BigInt(webhookPayload.amountRupiah),
        status: webhookPayload.status,
        senderNote: webhookPayload.senderNote,
        triggeredByUserId: ctx.user.id,
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'TOPUP_VA_SIMULATED_WEBHOOK',
        targetType: 'TOPUP',
        targetId: result.topup?.id ?? providerRef,
        terminal: getClientTerminal(req),
        reason: `Simulasi webhook ${parsed.data.bankCode} (${parsed.data.outcome}) ke VA ${parsed.data.vaNumber}`,
        metadataJson: {
          providerRef,
          vaNumber: parsed.data.vaNumber,
          amountRupiah: parsed.data.amountRupiah,
          outcome: parsed.data.outcome,
        },
      })

      return {
        simulated: true,
        deduplicated: result.deduplicated,
        webhookPayload,
        signatureVerified: true,
        topup: result.topup
          ? {
              ...result.topup,
              amountRupiah: Number(result.topup.amountRupiah),
              totalTransferRupiah: Number(result.topup.totalTransferRupiah),
            }
          : null,
      }
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : 'Simulasi VA gagal' })
    }
  })

  // Endpoint Webhook Resmi Bank / Payment Gateway (terproteksi HMAC-SHA256 & idempoten)
  api.post('/webhooks/bank-va', async (req, reply) => {
    const signatureHeader = req.headers['x-bank-signature']
    const signature = typeof signatureHeader === 'string' ? signatureHeader.trim() : ''
    const rawBody = JSON.stringify(req.body ?? {})

    if (!verifyBankWebhookSignature(rawBody, signature)) {
      memoryStore.appendAudit({
        actorUserId: null,
        actorUsername: 'external-webhook',
        actorRole: null,
        action: 'BANK_WEBHOOK_INVALID_SIGNATURE',
        targetType: 'WEBHOOK',
        targetId: 'bank-va',
        terminal: getClientTerminal(req),
        reason: 'Signature X-Bank-Signature tidak valid atau tidak ada',
        metadataJson: {},
      })
      return reply.code(401).send({ error: 'Signature webhook bank tidak valid' })
    }

    const parsed = bankVaWebhookSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Payload webhook tidak valid', details: parsed.error.flatten() })
    }

    try {
      const result = processBankVaWebhook(memoryStore, {
        providerRef: parsed.data.providerRef,
        vaNumber: parsed.data.vaNumber,
        bankCode: parsed.data.bankCode,
        amountRupiah: BigInt(parsed.data.amountRupiah),
        status: parsed.data.status,
        senderNote: parsed.data.senderNote,
      })

      memoryStore.appendAudit({
        actorUserId: 'usr_system_bank_api',
        actorUsername: 'system.bank.va',
        actorRole: 'OPERATOR_TEKNIS',
        action: 'BANK_VA_WEBHOOK_PROCESSED',
        targetType: 'TOPUP',
        targetId: result.topup?.id ?? parsed.data.providerRef,
        terminal: getClientTerminal(req),
        reason: `Webhook ${parsed.data.bankCode} status ${parsed.data.status}`,
        metadataJson: {
          providerRef: parsed.data.providerRef,
          vaNumber: parsed.data.vaNumber,
          amountRupiah: parsed.data.amountRupiah,
          deduplicated: result.deduplicated,
        },
      })

      return {
        status: 'ok',
        deduplicated: result.deduplicated,
        topupId: result.topup?.id ?? null,
      }
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : 'Gagal memproses webhook' })
    }
  })
}
