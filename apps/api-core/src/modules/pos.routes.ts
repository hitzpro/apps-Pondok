import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { memoryStore, type PosTerminalRecord } from '@pondok/db'
import {
  closeUmkmShift,
  executeUmkmBiometricPurchase,
  executeUmkmPurchase,
  getStudentDailySpentWib,
  hashSessionToken,
  createSessionToken,
  issueBiometricChallenge,
  PosDomainError,
  voidUmkmPurchase,
} from '@pondok/domain'
import {
  biometricChallengeSchema,
  cashierBiometricCheckoutSchema,
  closeShiftSchema,
  getWibDateKey,
  posCashSaleSchema,
  posCheckoutSchema,
  posVoidSchema,
  submitBiometricAuthSchema,
  terminalGeneratePinSchema,
  terminalLockOrderSchema,
  terminalPairSchema,
  terminalSubmitPinSchema,
} from '@pondok/shared'
import {
  clearDisplayCookie,
  extractDisplayToken,
  getClientTerminal,
  requireRoles,
  resolveSession,
  setDisplayCookie,
  verifyCsrfForCookieMutation,
} from '../plugins/auth'

const posTerminalBus = new EventEmitter()
posTerminalBus.setMaxListeners(200)

const PAIRING_PIN_TTL_MS = 15 * 60 * 1000
const PAIRING_RATE_WINDOW_MS = 5 * 60 * 1000
const PAIRING_RATE_MAX = 15

function checkPairRateLimit(ip: string): boolean {
  const key = `pair:${ip}`
  const now = Date.now()
  const entry = memoryStore.rateLimitMap.get(key)
  if (!entry || entry.resetAt <= now) {
    memoryStore.rateLimitMap.set(key, { count: 1, resetAt: now + PAIRING_RATE_WINDOW_MS })
    return true
  }
  entry.count += 1
  return entry.count <= PAIRING_RATE_MAX
}

function buildTerminalSnapshot(terminal: PosTerminalRecord, includePairingPin: boolean) {
  const umkm = memoryStore.umkmMerchants.get(terminal.umkmId)
  const student = terminal.studentId ? memoryStore.students.get(terminal.studentId) : null
  const cls = student ? memoryStore.classes.get(student.classId) : null
  const pinRec = student ? memoryStore.studentPins.get(student.id) : null
  const spentToday = student ? getStudentDailySpentWib(memoryStore, student.id) : 0n
  const remainingDailyLimit =
    student && student.dailyLimitRupiah > spentToday
      ? student.dailyLimitRupiah - spentToday
      : 0n

  let pinStatus: 'BELUM_ADA' | 'AKTIF' | 'TERKUNCI' = 'BELUM_ADA'
  if (pinRec) {
    pinStatus = pinRec.isLocked ? 'TERKUNCI' : 'AKTIF'
  }

  const nowMs = Date.now()
  const validPin =
    terminal.pairingPin &&
    terminal.pairingPinExpiresAt &&
    new Date(terminal.pairingPinExpiresAt).getTime() > nowMs
      ? terminal.pairingPin
      : null

  const biometricMethods = student
    ? Array.from(memoryStore.studentBiometrics.values())
        .filter((b) => b.studentId === student.id && b.status === 'AKTIF' && !b.isLocked)
        .map((b) => ({
          id: b.id,
          method: b.method,
          label: b.label,
          credentialId: b.credentialId,
        }))
    : []

  return {
    id: terminal.id,
    umkmId: terminal.umkmId,
    umkmName: umkm?.name ?? '-',
    umkmCategory: umkm?.category ?? '-',
    paired: terminal.paired,
    pairedAt: terminal.pairedAt,
    pairingPin: includePairingPin ? validPin : null,
    pairingPinExpiresAt: includePairingPin && validPin ? terminal.pairingPinExpiresAt : null,
    status: terminal.status,
    amountRupiah: terminal.amountRupiah !== null ? Number(terminal.amountRupiah) : null,
    largeTransactionThresholdRupiah: Number(memoryStore.policy.largeTransactionThresholdRupiah),
    student: student
      ? {
          id: student.id,
          nis: student.nis,
          fullName: student.fullName,
          className: cls?.name ?? '-',
          absenNo: student.absenNo,
          photoUrl: student.photoUrl,
          status: student.status,
          pinStatus,
          failedAttempts: pinRec?.failedAttempts ?? 0,
          dailyLimitRupiah: Number(student.dailyLimitRupiah),
          remainingDailyLimitRupiah: Number(remainingDailyLimit),
          biometricMethods,
        }
      : null,
    lastError: terminal.lastError,
    lastReceipt: terminal.lastReceipt,
    updatedAt: terminal.updatedAt,
  }
}

function broadcastTerminal(terminal: PosTerminalRecord) {
  posTerminalBus.emit(`terminal:${terminal.id}`, terminal)
}

function getOrCreateTerminalForCashier(umkmId: string, cashierUserId: string): PosTerminalRecord {
  const existing = Array.from(memoryStore.posTerminals.values()).find(
    (t) => t.umkmId === umkmId && t.cashierUserId === cashierUserId,
  )
  if (existing) {
    return existing
  }
  const now = new Date()
  const record: PosTerminalRecord = {
    id: `trm_${crypto.randomUUID()}`,
    umkmId,
    cashierUserId,
    pairingPin: crypto.randomInt(100_000, 1_000_000).toString(),
    pairingPinExpiresAt: new Date(now.getTime() + PAIRING_PIN_TTL_MS).toISOString(),
    paired: false,
    displayTokenHash: null,
    pairedAt: null,
    status: 'IDLE',
    studentId: null,
    amountRupiah: null,
    orderIdempotencyKey: null,
    lastError: null,
    lastReceipt: null,
    updatedAt: now.toISOString(),
  }
  memoryStore.posTerminals.set(record.id, record)
  return record
}

function resolveDisplayTerminal(req: FastifyRequest): PosTerminalRecord | null {
  const rawToken = extractDisplayToken(req)
  if (!rawToken) return null
  const tokenHash = hashSessionToken(rawToken)
  const terminal = Array.from(memoryStore.posTerminals.values()).find(
    (t) => t.paired && t.displayTokenHash === tokenHash,
  )
  return terminal ?? null
}

export async function registerPosRoutes(api: FastifyInstance) {
  // Daftar kelas & unit UMKM untuk layar kasir POS
  api.get('/pos/classes', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'UMKM',
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'PIMPINAN',
    ])
    if (!ctx) return

    const classes = Array.from(memoryStore.classes.values()).map((c) => ({
      id: c.id,
      name: c.name,
      level: c.level,
      gender: c.gender,
    }))

    const umkm = Array.from(memoryStore.umkmMerchants.values())
      .filter((u) => ctx.user.role !== 'UMKM' || u.userId === ctx.user.id)
      .map((u) => {
        const acc = memoryStore.ledgerAccounts.get(u.ledgerAccountId)
        return {
          id: u.id,
          name: u.name,
          category: u.category,
          balanceRupiah: Number(acc?.balanceRupiah ?? 0n),
        }
      })

    return {
      classes,
      umkm,
      largeTransactionThresholdRupiah: Number(memoryStore.policy.largeTransactionThresholdRupiah),
    }
  })

  // Pencarian santri berdasarkan Kelas + Nama (atau NIS)
  api.get('/pos/lookup', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['UMKM', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const query = req.query as { classId?: string; q?: string }
    const classId = query.classId?.trim() ?? ''
    const q = query.q?.trim().toLowerCase() ?? ''
    if (!classId) {
      return reply.code(400).send({ error: 'Pilih kelas santri terlebih dahulu' })
    }

    const cls = memoryStore.classes.get(classId)
    if (!cls) {
      return reply.code(404).send({ error: 'Kelas tidak ditemukan' })
    }

    const matches = Array.from(memoryStore.students.values())
      .filter((s) => s.classId === classId)
      .filter((s) => {
        if (!q) return true
        return s.fullName.toLowerCase().includes(q) || s.nis.toLowerCase().includes(q)
      })
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'id'))
      .slice(0, 30)
      .map((student) => {
        const pinRec = memoryStore.studentPins.get(student.id)
        const spentToday = getStudentDailySpentWib(memoryStore, student.id)
        const remainingDailyLimit =
          student.dailyLimitRupiah > spentToday ? student.dailyLimitRupiah - spentToday : 0n

        let pinStatus: 'BELUM_ADA' | 'AKTIF' | 'TERKUNCI' = 'BELUM_ADA'
        if (pinRec) {
          pinStatus = pinRec.isLocked ? 'TERKUNCI' : 'AKTIF'
        }

        const activeBiometricCount = Array.from(memoryStore.studentBiometrics.values()).filter(
          (b) => b.studentId === student.id && b.status === 'AKTIF' && !b.isLocked,
        ).length

        return {
          id: student.id,
          nis: student.nis,
          fullName: student.fullName,
          classId: student.classId,
          className: cls.name,
          absenNo: student.absenNo,
          photoUrl: student.photoUrl,
          status: student.status,
          pinStatus,
          hasBiometric: activeBiometricCount > 0,
          failedAttempts: pinRec?.failedAttempts ?? 0,
          dailyLimitRupiah: Number(student.dailyLimitRupiah),
          spentTodayRupiah: Number(spentToday),
          remainingDailyLimitRupiah: Number(remainingDailyLimit),
        }
      })

    return { students: matches }
  })

  // === Pairing & Sinkronisasi Real-Time Kasir <-> Layar Santri (/layar-santri) ===

  // Kasir mengambil/membuat state terminal aktif beserta PIN koneksi 6-digit
  api.get('/pos/terminal/cashier-state', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['UMKM', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const query = req.query as { umkmId?: string }
    const umkmId = query.umkmId?.trim() ?? ''
    const umkm = memoryStore.umkmMerchants.get(umkmId)
    if (!umkm) return reply.code(404).send({ error: 'Unit UMKM tidak ditemukan' })
    if (ctx.user.role === 'UMKM' && umkm.userId !== ctx.user.id) {
      return reply.code(403).send({ error: 'Tidak memiliki akses ke unit UMKM ini' })
    }

    const terminal = getOrCreateTerminalForCashier(umkm.id, ctx.user.id)
    return { terminal: buildTerminalSnapshot(terminal, true) }
  })

  // Kasir men-generate PIN koneksi 6-digit baru untuk menghubungkan Layar Santri
  api.post('/pos/terminal/generate-pin', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['UMKM', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const parsed = terminalGeneratePinSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Unit UMKM wajib diisi' })
    }

    const umkm = memoryStore.umkmMerchants.get(parsed.data.umkmId)
    if (!umkm) return reply.code(404).send({ error: 'Unit UMKM tidak ditemukan' })
    if (ctx.user.role === 'UMKM' && umkm.userId !== ctx.user.id) {
      return reply.code(403).send({ error: 'Tidak memiliki akses ke unit UMKM ini' })
    }

    const terminal = getOrCreateTerminalForCashier(umkm.id, ctx.user.id)
    const now = new Date()
    terminal.pairingPin = crypto.randomInt(100_000, 1_000_000).toString()
    terminal.pairingPinExpiresAt = new Date(now.getTime() + PAIRING_PIN_TTL_MS).toISOString()
    terminal.paired = false
    terminal.displayTokenHash = null
    terminal.pairedAt = null
    terminal.status = 'IDLE'
    terminal.studentId = null
    terminal.amountRupiah = null
    terminal.orderIdempotencyKey = null
    terminal.lastError = null
    terminal.lastReceipt = null
    terminal.updatedAt = now.toISOString()

    broadcastTerminal(terminal)
    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'TERMINAL_PAIRING_PIN_GENERATED',
      targetType: 'POS_TERMINAL',
      targetId: terminal.id,
      terminal: getClientTerminal(req),
      reason: `Generate PIN koneksi baru untuk ${umkm.name}`,
      metadataJson: { umkmId: umkm.id },
    })

    return { terminal: buildTerminalSnapshot(terminal, true) }
  })

  // Kasir memutus koneksi Layar Santri yang terhubung
  api.post('/pos/terminal/disconnect', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['UMKM', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const parsed = terminalGeneratePinSchema.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'Unit UMKM wajib diisi' })

    const terminal = getOrCreateTerminalForCashier(parsed.data.umkmId, ctx.user.id)
    const now = new Date()
    terminal.paired = false
    terminal.displayTokenHash = null
    terminal.pairedAt = null
    terminal.pairingPin = crypto.randomInt(100_000, 1_000_000).toString()
    terminal.pairingPinExpiresAt = new Date(now.getTime() + PAIRING_PIN_TTL_MS).toISOString()
    terminal.status = 'IDLE'
    terminal.studentId = null
    terminal.amountRupiah = null
    terminal.orderIdempotencyKey = null
    terminal.lastError = null
    terminal.lastReceipt = null
    terminal.updatedAt = now.toISOString()

    broadcastTerminal(terminal)
    return { terminal: buildTerminalSnapshot(terminal, true) }
  })

  // Kasir mengunci nominal & memilih santri -> otomatis tampil di /layar-santri dan preview kasir
  api.post('/pos/terminal/lock-order', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['UMKM', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const parsed = terminalLockOrderSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Nominal dan santri wajib diisi' })
    }

    const umkm = memoryStore.umkmMerchants.get(parsed.data.umkmId)
    if (!umkm) return reply.code(404).send({ error: 'Unit UMKM tidak ditemukan' })
    if (ctx.user.role === 'UMKM' && umkm.userId !== ctx.user.id) {
      return reply.code(403).send({ error: 'Tidak memiliki akses ke unit UMKM ini' })
    }

    const student = memoryStore.students.get(parsed.data.studentId)
    if (!student) return reply.code(404).send({ error: 'Santri tidak ditemukan' })

    const terminal = getOrCreateTerminalForCashier(umkm.id, ctx.user.id)
    terminal.status = 'AWAITING_PIN'
    terminal.studentId = student.id
    terminal.amountRupiah = BigInt(parsed.data.amountRupiah)
    terminal.orderIdempotencyKey = `pos_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`
    terminal.lastError = null
    terminal.lastReceipt = null
    terminal.updatedAt = new Date().toISOString()

    broadcastTerminal(terminal)
    return { terminal: buildTerminalSnapshot(terminal, true) }
  })

  // Kasir membatalkan antrean PIN aktif / kembali ke posisi menunggu (IDLE)
  api.post('/pos/terminal/cancel-order', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['UMKM', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const parsed = terminalGeneratePinSchema.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'Unit UMKM wajib diisi' })

    const terminal = getOrCreateTerminalForCashier(parsed.data.umkmId, ctx.user.id)
    terminal.status = 'IDLE'
    terminal.studentId = null
    terminal.amountRupiah = null
    terminal.orderIdempotencyKey = null
    terminal.lastError = null
    terminal.lastReceipt = null
    terminal.updatedAt = new Date().toISOString()

    broadcastTerminal(terminal)
    return { terminal: buildTerminalSnapshot(terminal, true) }
  })

  // Perangkat /layar-santri memasukkan PIN 6-digit untuk terhubung ke komputer kasir
  api.post('/pos/terminal/pair', async (req, reply) => {
    const ip = getClientTerminal(req)
    if (!checkPairRateLimit(ip)) {
      return reply.code(429).send({ error: 'Terlalu banyak percobaan PIN koneksi. Tunggu beberapa menit.' })
    }

    const parsed = terminalPairSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'PIN koneksi harus 6 digit angka' })
    }

    const nowMs = Date.now()
    const terminal = Array.from(memoryStore.posTerminals.values()).find(
      (t) =>
        t.pairingPin === parsed.data.pairingPin &&
        t.pairingPinExpiresAt &&
        new Date(t.pairingPinExpiresAt).getTime() > nowMs,
    )
    if (!terminal) {
      return reply.code(401).send({ error: 'PIN koneksi tidak cocok atau sudah kedaluwarsa' })
    }

    const { rawToken, tokenHash } = createSessionToken()
    const nowIso = new Date(nowMs).toISOString()
    terminal.paired = true
    terminal.pairingPin = null
    terminal.pairingPinExpiresAt = null
    terminal.displayTokenHash = tokenHash
    terminal.pairedAt = nowIso
    terminal.updatedAt = nowIso

    setDisplayCookie(req, reply, rawToken)
    broadcastTerminal(terminal)

    memoryStore.appendAudit({
      actorUserId: terminal.cashierUserId,
      actorUsername: 'layar-santri',
      actorRole: 'UMKM',
      action: 'TERMINAL_DISPLAY_PAIRED',
      targetType: 'POS_TERMINAL',
      targetId: terminal.id,
      terminal: ip,
      reason: 'Perangkat Layar Santri berhasil terhubung via PIN koneksi 6 digit',
      metadataJson: { umkmId: terminal.umkmId },
    })

    return { paired: true, terminal: buildTerminalSnapshot(terminal, false) }
  })

  // Perangkat /layar-santri membaca status layarnya saat ini
  api.get('/pos/terminal/display-state', async (req) => {
    const terminal = resolveDisplayTerminal(req)
    if (!terminal) {
      return { paired: false, terminal: null }
    }
    return { paired: true, terminal: buildTerminalSnapshot(terminal, false) }
  })

  // Perangkat /layar-santri memutus koneksinya sendiri
  api.post('/pos/terminal/unpair', async (req, reply) => {
    if (!verifyCsrfForCookieMutation(req)) {
      return reply.code(403).send({ error: 'Header keamanan tidak valid' })
    }
    const terminal = resolveDisplayTerminal(req)
    if (terminal) {
      const now = new Date()
      terminal.paired = false
      terminal.displayTokenHash = null
      terminal.pairedAt = null
      terminal.pairingPin = crypto.randomInt(100_000, 1_000_000).toString()
      terminal.pairingPinExpiresAt = new Date(now.getTime() + PAIRING_PIN_TTL_MS).toISOString()
      terminal.updatedAt = now.toISOString()
      broadcastTerminal(terminal)
    }
    clearDisplayCookie(req, reply)
    return { paired: false }
  })

  // Santri memasukkan PIN 4-digit di /layar-santri -> potong saldo & update kedua layar seketika
  api.post('/pos/terminal/submit-pin', async (req, reply) => {
    if (!verifyCsrfForCookieMutation(req)) {
      return reply.code(403).send({ error: 'Header keamanan tidak valid' })
    }
    const terminal = resolveDisplayTerminal(req)
    if (!terminal) {
      return reply.code(401).send({ error: 'Layar Santri belum terhubung ke kasir' })
    }
    if (terminal.status !== 'AWAITING_PIN' || !terminal.studentId || terminal.amountRupiah === null) {
      return reply.code(400).send({ error: 'Tidak ada tagihan aktif dari kasir saat ini' })
    }

    const parsed = terminalSubmitPinSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'PIN santri harus 4 digit angka' })
    }

    const umkm = memoryStore.umkmMerchants.get(terminal.umkmId)
    if (!umkm) return reply.code(404).send({ error: 'Unit UMKM tidak ditemukan' })
    const student = memoryStore.students.get(terminal.studentId)
    if (!student) return reply.code(404).send({ error: 'Santri tidak ditemukan' })

    const idemKey =
      parsed.data.idempotencyKey ||
      terminal.orderIdempotencyKey ||
      `pos_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`

    try {
      const autoNote = `Transaksi di ${umkm.name}`
      const result = executeUmkmPurchase(memoryStore, {
        umkmId: umkm.id,
        studentId: student.id,
        amountRupiah: terminal.amountRupiah,
        pin: parsed.data.pin,
        itemNote: autoNote,
        cashierUserId: terminal.cashierUserId,
        idempotencyKey: idemKey,
      })

      const receipt = {
        receiptNo: result.transaction.receiptNo,
        studentName: student.fullName,
        amountRupiah: Number(result.transaction.amountRupiah),
        remainingBalanceRupiah: Number(result.remainingBalanceRupiah),
        remainingDailyLimitRupiah: Number(result.remainingDailyLimitRupiah),
      }
      terminal.status = 'PAID'
      terminal.lastError = null
      terminal.lastReceipt = receipt
      terminal.updatedAt = new Date().toISOString()
      broadcastTerminal(terminal)

      memoryStore.appendAudit({
        actorUserId: terminal.cashierUserId,
        actorUsername: 'layar-santri',
        actorRole: 'UMKM',
        action: 'UMKM_POS_CHECKOUT',
        targetType: 'UMKM_TX',
        targetId: result.transaction.id,
        terminal: getClientTerminal(req),
        reason: `${autoNote} (melalui Layar Santri)`,
        metadataJson: {
          umkmId: umkm.id,
          studentId: student.id,
          amountRupiah: Number(result.transaction.amountRupiah),
          receiptNo: result.transaction.receiptNo,
        },
      })

      return {
        terminal: buildTerminalSnapshot(terminal, false),
        receipt,
      }
    } catch (err) {
      if (err instanceof PosDomainError) {
        terminal.lastError = err.message
        terminal.updatedAt = new Date().toISOString()
        broadcastTerminal(terminal)

        if (err.code === 'PIN_INVALID' || err.code === 'PIN_LOCKED_ON_ATTEMPT') {
          memoryStore.appendAudit({
            actorUserId: terminal.cashierUserId,
            actorUsername: 'layar-santri',
            actorRole: 'UMKM',
            action: err.code === 'PIN_LOCKED_ON_ATTEMPT' ? 'PIN_LOCKED' : 'PIN_FAILED_ATTEMPT',
            targetType: 'STUDENT_PIN',
            targetId: student.id,
            terminal: getClientTerminal(req),
            reason: err.message,
            metadataJson: { umkmId: umkm.id },
          })
        }
        return reply.code(err.statusCode).send({ error: err.message, code: err.code })
      }
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Transaksi gagal' })
    }
  })

  // Minta tantangan biometrik sekali pakai (untuk Passkey WebAuthn / RFID / USB Scanner)
  api.post('/pos/terminal/biometric-challenge', async (req, reply) => {
    if (!verifyCsrfForCookieMutation(req)) {
      return reply.code(403).send({ error: 'Header keamanan tidak valid' })
    }

    let terminal = resolveDisplayTerminal(req)
    if (!terminal) {
      const ctx = await requireRoles(req, reply, ['UMKM', 'ADMIN_KEUANGAN'])
      if (!ctx) return
      const parsed = biometricChallengeSchema.safeParse(req.body ?? {})
      const umkmId = parsed.success ? parsed.data.umkmId : undefined
      if (umkmId) {
        terminal = getOrCreateTerminalForCashier(umkmId, ctx.user.id)
      }
    }

    if (!terminal) {
      return reply.code(401).send({ error: 'Terminal POS belum terhubung atau belum terkunci' })
    }
    if (terminal.status !== 'AWAITING_PIN' || !terminal.studentId) {
      return reply.code(400).send({ error: 'Tidak ada tagihan aktif untuk verifikasi biometrik' })
    }

    const challenge = issueBiometricChallenge(memoryStore, terminal.id, terminal.studentId)
    return {
      challengeId: challenge.id,
      challenge: challenge.challenge,
      expiresAt: challenge.expiresAt,
    }
  })

  // Santri memindai Biometrik / Kartu NFC di /layar-santri -> potong saldo & update dua layar
  api.post('/pos/terminal/submit-biometric', async (req, reply) => {
    if (!verifyCsrfForCookieMutation(req)) {
      return reply.code(403).send({ error: 'Header keamanan tidak valid' })
    }
    const terminal = resolveDisplayTerminal(req)
    if (!terminal) {
      return reply.code(401).send({ error: 'Layar Santri belum terhubung ke kasir' })
    }
    if (terminal.status !== 'AWAITING_PIN' || !terminal.studentId || terminal.amountRupiah === null) {
      return reply.code(400).send({ error: 'Tidak ada tagihan aktif dari kasir saat ini' })
    }

    const parsed = submitBiometricAuthSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Payload verifikasi biometrik tidak valid' })
    }

    const umkm = memoryStore.umkmMerchants.get(terminal.umkmId)
    if (!umkm) return reply.code(404).send({ error: 'Unit UMKM tidak ditemukan' })
    const student = memoryStore.students.get(terminal.studentId)
    if (!student) return reply.code(404).send({ error: 'Santri tidak ditemukan' })

    const idemKey =
      parsed.data.idempotencyKey ||
      terminal.orderIdempotencyKey ||
      `pos_bio_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`

    try {
      const autoNote = `Transaksi di ${umkm.name} (Biometrik)`
      const result = executeUmkmBiometricPurchase(memoryStore, {
        terminalId: terminal.id,
        umkmId: umkm.id,
        studentId: student.id,
        amountRupiah: terminal.amountRupiah,
        challengeId: parsed.data.challengeId,
        credentialId: parsed.data.credentialId,
        tokenSecret: parsed.data.tokenSecret,
        clientDataJsonBase64: parsed.data.clientDataJsonBase64,
        authenticatorDataBase64: parsed.data.authenticatorDataBase64,
        signatureBase64: parsed.data.signatureBase64,
        itemNote: autoNote,
        cashierUserId: terminal.cashierUserId,
        idempotencyKey: idemKey,
      })

      const receipt = {
        receiptNo: result.transaction.receiptNo,
        studentName: student.fullName,
        amountRupiah: Number(result.transaction.amountRupiah),
        remainingBalanceRupiah: Number(result.remainingBalanceRupiah),
        remainingDailyLimitRupiah: Number(result.remainingDailyLimitRupiah),
      }
      terminal.status = 'PAID'
      terminal.lastError = null
      terminal.lastReceipt = receipt
      terminal.updatedAt = new Date().toISOString()
      broadcastTerminal(terminal)

      memoryStore.appendAudit({
        actorUserId: terminal.cashierUserId,
        actorUsername: 'layar-santri-biometrik',
        actorRole: 'UMKM',
        action: 'UMKM_POS_CHECKOUT_BIOMETRIC',
        targetType: 'UMKM_TX',
        targetId: result.transaction.id,
        terminal: getClientTerminal(req),
        reason: `${autoNote} (melalui Layar Santri)`,
        metadataJson: {
          umkmId: umkm.id,
          studentId: student.id,
          amountRupiah: Number(result.transaction.amountRupiah),
          receiptNo: result.transaction.receiptNo,
        },
      })

      return { terminal: buildTerminalSnapshot(terminal, false), receipt }
    } catch (err) {
      if (err instanceof PosDomainError) {
        terminal.lastError = err.message
        terminal.updatedAt = new Date().toISOString()
        broadcastTerminal(terminal)
        return reply.code(err.statusCode).send({ error: err.message, code: err.code })
      }
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Verifikasi biometrik gagal' })
    }
  })

  // Eksekusi transaksi biometrik langsung di sisi kasir (misal scanner USB di komputer kasir)
  api.post('/pos/checkout-biometric', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['UMKM', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const parsed = cashierBiometricCheckoutSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input checkout biometrik tidak valid' })
    }

    const umkm = memoryStore.umkmMerchants.get(parsed.data.umkmId)
    if (!umkm) return reply.code(404).send({ error: 'Unit UMKM tidak ditemukan' })
    if (ctx.user.role === 'UMKM' && umkm.userId !== ctx.user.id) {
      return reply.code(403).send({ error: 'Anda hanya dapat bertransaksi atas nama UMKM Anda sendiri' })
    }

    const terminal = getOrCreateTerminalForCashier(umkm.id, ctx.user.id)

    try {
      const autoNote = `Transaksi di ${umkm.name} (Biometrik Kasir)`
      const result = executeUmkmBiometricPurchase(memoryStore, {
        terminalId: terminal.id,
        umkmId: umkm.id,
        studentId: parsed.data.studentId,
        amountRupiah: BigInt(parsed.data.amountRupiah),
        challengeId: parsed.data.challengeId,
        credentialId: parsed.data.credentialId,
        tokenSecret: parsed.data.tokenSecret,
        clientDataJsonBase64: parsed.data.clientDataJsonBase64,
        authenticatorDataBase64: parsed.data.authenticatorDataBase64,
        signatureBase64: parsed.data.signatureBase64,
        itemNote: autoNote,
        cashierUserId: ctx.user.id,
        idempotencyKey: parsed.data.idempotencyKey,
      })

      const stu = memoryStore.students.get(parsed.data.studentId)
      terminal.status = 'PAID'
      terminal.lastError = null
      terminal.lastReceipt = {
        receiptNo: result.transaction.receiptNo,
        studentName: stu?.fullName ?? '-',
        amountRupiah: Number(result.transaction.amountRupiah),
        remainingBalanceRupiah: Number(result.remainingBalanceRupiah),
        remainingDailyLimitRupiah: Number(result.remainingDailyLimitRupiah),
      }
      terminal.updatedAt = new Date().toISOString()
      broadcastTerminal(terminal)

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'UMKM_POS_CHECKOUT_BIOMETRIC',
        targetType: 'UMKM_TX',
        targetId: result.transaction.id,
        terminal: getClientTerminal(req),
        reason: autoNote,
        metadataJson: {
          umkmId: umkm.id,
          studentId: parsed.data.studentId,
          amountRupiah: parsed.data.amountRupiah,
          receiptNo: result.transaction.receiptNo,
        },
      })

      return {
        deduplicated: result.deduplicated,
        transaction: {
          ...result.transaction,
          amountRupiah: Number(result.transaction.amountRupiah),
        },
        remainingBalanceRupiah: Number(result.remainingBalanceRupiah),
        remainingDailyLimitRupiah: Number(result.remainingDailyLimitRupiah),
      }
    } catch (err) {
      if (err instanceof PosDomainError) {
        return reply.code(err.statusCode).send({ error: err.message, code: err.code })
      }
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Checkout biometrik gagal' })
    }
  })

  // SSE Real-Time Stream untuk kedua sisi (/kasir preview dan /layar-santri)
  api.get('/pos/terminal/stream', async (req, reply) => {
    const query = req.query as { terminalId?: string; role?: string }
    let terminal: PosTerminalRecord | undefined
    let includePairingPin = false

    if (query.role === 'display') {
      terminal = resolveDisplayTerminal(req) ?? undefined
      includePairingPin = false
    } else {
      const ctx = resolveSession(req)
      if (ctx && (ctx.user.role === 'UMKM' || ctx.user.role === 'ADMIN_KEUANGAN')) {
        const candidate = query.terminalId ? memoryStore.posTerminals.get(query.terminalId) : undefined
        if (candidate && (ctx.user.role === 'ADMIN_KEUANGAN' || candidate.cashierUserId === ctx.user.id)) {
          terminal = candidate
          includePairingPin = true
        }
      }
      if (!terminal) {
        terminal = resolveDisplayTerminal(req) ?? undefined
        includePairingPin = false
      }
    }

    if (!terminal) {
      return reply.code(401).send({ error: 'Terminal tidak terautentikasi' })
    }

    reply.hijack()
    const rawRes = reply.raw
    rawRes.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })

    const sendSnapshot = (latest: PosTerminalRecord) => {
      if (rawRes.writableEnded) return
      const payload = JSON.stringify(buildTerminalSnapshot(latest, includePairingPin))
      rawRes.write(`data: ${payload}\n\n`)
    }

    sendSnapshot(terminal)

    const eventName = `terminal:${terminal.id}`
    const listener = (updated: PosTerminalRecord) => sendSnapshot(updated)
    posTerminalBus.on(eventName, listener)

    const keepAlive = setInterval(() => {
      if (!rawRes.writableEnded) {
        rawRes.write(': ping\n\n')
      }
    }, 20_000)

    req.raw.on('close', () => {
      clearInterval(keepAlive)
      posTerminalBus.off(eventName, listener)
      if (!rawRes.writableEnded) {
        rawRes.end()
      }
    })
  })

  // Eksekusi transaksi belanja langsung dari layar kasir (jika tidak memakai Layar Santri terpisah)
  api.post('/pos/checkout', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['UMKM', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const parsed = posCheckoutSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input transaksi kasir tidak valid', details: parsed.error.flatten() })
    }

    const umkm = memoryStore.umkmMerchants.get(parsed.data.umkmId)
    if (!umkm) return reply.code(404).send({ error: 'Unit UMKM tidak ditemukan' })
    if (ctx.user.role === 'UMKM' && umkm.userId !== ctx.user.id) {
      return reply.code(403).send({ error: 'Anda hanya dapat bertransaksi atas nama UMKM Anda sendiri' })
    }

    const terminal = Array.from(memoryStore.posTerminals.values()).find(
      (t) => t.umkmId === umkm.id && t.cashierUserId === ctx.user.id,
    )

    try {
      const autoNote = `Transaksi di ${umkm.name}`
      const result = executeUmkmPurchase(memoryStore, {
        umkmId: parsed.data.umkmId,
        studentId: parsed.data.studentId,
        amountRupiah: BigInt(parsed.data.amountRupiah),
        pin: parsed.data.pin,
        itemNote: autoNote,
        cashierUserId: ctx.user.id,
        idempotencyKey: parsed.data.idempotencyKey,
      })

      if (terminal) {
        const stu = memoryStore.students.get(parsed.data.studentId)
        terminal.status = 'PAID'
        terminal.lastError = null
        terminal.lastReceipt = {
          receiptNo: result.transaction.receiptNo,
          studentName: stu?.fullName ?? '-',
          amountRupiah: Number(result.transaction.amountRupiah),
          remainingBalanceRupiah: Number(result.remainingBalanceRupiah),
          remainingDailyLimitRupiah: Number(result.remainingDailyLimitRupiah),
        }
        terminal.updatedAt = new Date().toISOString()
        broadcastTerminal(terminal)
      }

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'UMKM_POS_CHECKOUT',
        targetType: 'UMKM_TX',
        targetId: result.transaction.id,
        terminal: getClientTerminal(req),
        reason: autoNote,
        metadataJson: {
          umkmId: umkm.id,
          studentId: parsed.data.studentId,
          amountRupiah: parsed.data.amountRupiah,
          receiptNo: result.transaction.receiptNo,
          deduplicated: result.deduplicated,
        },
      })

      return {
        deduplicated: result.deduplicated,
        transaction: {
          ...result.transaction,
          amountRupiah: Number(result.transaction.amountRupiah),
        },
        remainingBalanceRupiah: Number(result.remainingBalanceRupiah),
        remainingDailyLimitRupiah: Number(result.remainingDailyLimitRupiah),
      }
    } catch (err) {
      if (err instanceof PosDomainError) {
        if (terminal) {
          terminal.lastError = err.message
          terminal.updatedAt = new Date().toISOString()
          broadcastTerminal(terminal)
        }
        if (err.code === 'PIN_INVALID' || err.code === 'PIN_LOCKED_ON_ATTEMPT') {
          memoryStore.appendAudit({
            actorUserId: ctx.user.id,
            actorUsername: ctx.user.username,
            actorRole: ctx.user.role,
            action: err.code === 'PIN_LOCKED_ON_ATTEMPT' ? 'PIN_LOCKED' : 'PIN_FAILED_ATTEMPT',
            targetType: 'STUDENT_PIN',
            targetId: parsed.data.studentId,
            terminal: getClientTerminal(req),
            reason: err.message,
            metadataJson: { umkmId: umkm.id },
          })
        }
        return reply.code(err.statusCode).send({ error: err.message, code: err.code })
      }
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Transaksi gagal' })
    }
  })

  // Void cepat dalam jendela 5 menit setelah transaksi
  api.post('/pos/transactions/:id/void', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['UMKM', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const existing = memoryStore.umkmTransactions.get(id)
    if (!existing) return reply.code(404).send({ error: 'Transaksi tidak ditemukan' })

    const umkm = memoryStore.umkmMerchants.get(existing.umkmId)
    if (ctx.user.role === 'UMKM' && umkm?.userId !== ctx.user.id) {
      return reply.code(403).send({ error: 'Anda hanya dapat membatalkan transaksi milik UMKM Anda' })
    }

    const parsed = posVoidSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Alasan pembatalan minimal 5 karakter wajib diisi' })
    }

    try {
      const tx = voidUmkmPurchase(memoryStore, {
        transactionId: id,
        reason: parsed.data.reason,
        actorUserId: ctx.user.id,
      })

      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'UMKM_POS_VOID',
        targetType: 'UMKM_TX',
        targetId: tx.id,
        terminal: getClientTerminal(req),
        reason: parsed.data.reason,
        metadataJson: {
          umkmId: tx.umkmId,
          studentId: tx.studentId,
          amountRupiah: Number(tx.amountRupiah),
          voidJournalId: tx.voidJournalId,
        },
      })

      return {
        transaction: {
          ...tx,
          amountRupiah: Number(tx.amountRupiah),
        },
      }
    } catch (err) {
      if (err instanceof PosDomainError) {
        return reply.code(err.statusCode).send({ error: err.message, code: err.code })
      }
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Gagal membatalkan transaksi' })
    }
  })

  // Penjualan tunai non-santri (terpisah total dari ledger dompet santri)
  api.post('/pos/cash-sales', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['UMKM', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const parsed = posCashSaleSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input penjualan tunai tidak valid' })
    }

    const umkm = memoryStore.umkmMerchants.get(parsed.data.umkmId)
    if (!umkm) return reply.code(404).send({ error: 'Unit UMKM tidak ditemukan' })
    if (ctx.user.role === 'UMKM' && umkm.userId !== ctx.user.id) {
      return reply.code(403).send({ error: 'Anda hanya dapat mencatat penjualan tunai UMKM Anda' })
    }

    const record = {
      id: `cs_${crypto.randomUUID()}`,
      umkmId: umkm.id,
      amountRupiah: BigInt(parsed.data.amountRupiah),
      note: parsed.data.note,
      recordedByUserId: ctx.user.id,
      createdAt: new Date().toISOString(),
    }
    memoryStore.umkmCashSales.set(record.id, record)

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'UMKM_CASH_SALE_RECORDED',
      targetType: 'UMKM_CASH_SALE',
      targetId: record.id,
      terminal: getClientTerminal(req),
      reason: parsed.data.note,
      metadataJson: { umkmId: umkm.id, amountRupiah: parsed.data.amountRupiah },
    })

    return {
      cashSale: {
        ...record,
        amountRupiah: Number(record.amountRupiah),
      },
    }
  })

  // Ringkasan harian & daftar transaksi kasir UMKM
  api.get('/pos/summary', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'UMKM',
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'PIMPINAN',
    ])
    if (!ctx) return

    const todayKey = getWibDateKey()
    const allowedUmkmIds = new Set(
      Array.from(memoryStore.umkmMerchants.values())
        .filter((u) => ctx.user.role !== 'UMKM' || u.userId === ctx.user.id)
        .map((u) => u.id),
    )

    const nowMs = Date.now()
    const transactions = Array.from(memoryStore.umkmTransactions.values())
      .filter((tx) => allowedUmkmIds.has(tx.umkmId))
      .reverse()
      .map((tx) => {
        const student = memoryStore.students.get(tx.studentId)
        const cls = student ? memoryStore.classes.get(student.classId) : null
        const umkm = memoryStore.umkmMerchants.get(tx.umkmId)
        const canVoidNow =
          tx.status === 'SELESAI' && nowMs <= new Date(tx.voidDeadlineAt).getTime()
        return {
          ...tx,
          amountRupiah: Number(tx.amountRupiah),
          studentName: student?.fullName ?? '-',
          studentNis: student?.nis ?? '-',
          className: cls?.name ?? '-',
          umkmName: umkm?.name ?? '-',
          canVoidNow,
        }
      })

    const cashSales = Array.from(memoryStore.umkmCashSales.values())
      .filter((cs) => allowedUmkmIds.has(cs.umkmId))
      .reverse()
      .map((cs) => {
        const umkm = memoryStore.umkmMerchants.get(cs.umkmId)
        return {
          ...cs,
          amountRupiah: Number(cs.amountRupiah),
          umkmName: umkm?.name ?? '-',
        }
      })

    const perUmkm = Array.from(memoryStore.umkmMerchants.values())
      .filter((u) => allowedUmkmIds.has(u.id))
      .map((u) => {
        const acc = memoryStore.ledgerAccounts.get(u.ledgerAccountId)
        let todaySalesCount = 0
        let todaySalesRupiah = 0n
        let todayVoidCount = 0
        for (const tx of memoryStore.umkmTransactions.values()) {
          if (tx.umkmId !== u.id) continue
          if (getWibDateKey(tx.createdAt) !== todayKey) continue
          if (tx.status === 'SELESAI') {
            todaySalesCount += 1
            todaySalesRupiah += tx.amountRupiah
          } else {
            todayVoidCount += 1
          }
        }
        let todayCashSalesRupiah = 0n
        for (const cs of memoryStore.umkmCashSales.values()) {
          if (cs.umkmId !== u.id) continue
          if (getWibDateKey(cs.createdAt) !== todayKey) continue
          todayCashSalesRupiah += cs.amountRupiah
        }
        return {
          umkmId: u.id,
          name: u.name,
          category: u.category,
          hakUmkmBalanceRupiah: Number(acc?.balanceRupiah ?? 0n),
          todaySalesCount,
          todaySalesRupiah: Number(todaySalesRupiah),
          todayVoidCount,
          todayCashSalesRupiah: Number(todayCashSalesRupiah),
        }
      })

    const shiftCloses = Array.from(memoryStore.posShiftCloses.values())
      .filter((sc) => allowedUmkmIds.has(sc.umkmId))
      .reverse()
      .slice(0, 30)
      .map((sc) => {
        const umkm = memoryStore.umkmMerchants.get(sc.umkmId)
        const closer = memoryStore.users.get(sc.closedByUserId)
        return {
          ...sc,
          umkmName: umkm?.name ?? '-',
          closedByName: closer?.fullName ?? sc.closedByUserId,
          studentSalesRupiah: Number(sc.studentSalesRupiah),
          expectedCashRupiah: Number(sc.expectedCashRupiah),
          actualCashRupiah: Number(sc.actualCashRupiah),
          discrepancyRupiah: Number(sc.discrepancyRupiah),
        }
      })

    return {
      todayWib: todayKey,
      perUmkm,
      transactions: transactions.slice(0, 100),
      cashSales: cashSales.slice(0, 50),
      shiftCloses,
    }
  })

  // Tutup Shift / Tutup Hari Kasir
  api.post('/pos/shift-close', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['UMKM', 'ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const parsed = closeShiftSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input tutup shift kasir tidak valid' })
    }

    const umkm = memoryStore.umkmMerchants.get(parsed.data.umkmId)
    if (!umkm) return reply.code(404).send({ error: 'Unit UMKM tidak ditemukan' })
    if (ctx.user.role === 'UMKM' && umkm.userId !== ctx.user.id) {
      return reply.code(403).send({ error: 'Anda hanya dapat menutup shift unit UMKM milik Anda' })
    }

    const shiftClose = closeUmkmShift(memoryStore, {
      umkmId: umkm.id,
      closedByUserId: ctx.user.id,
      actualCashRupiah: BigInt(parsed.data.actualCashRupiah),
      note: parsed.data.note,
    })

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'UMKM_SHIFT_CLOSED',
      targetType: 'POS_SHIFT_CLOSE',
      targetId: shiftClose.id,
      terminal: getClientTerminal(req),
      reason: `Tutup shift ${umkm.name} (${shiftClose.shiftDateWib})`,
      metadataJson: {
        umkmId: umkm.id,
        expectedCashRupiah: Number(shiftClose.expectedCashRupiah),
        actualCashRupiah: Number(shiftClose.actualCashRupiah),
        discrepancyRupiah: Number(shiftClose.discrepancyRupiah),
      },
    })

    return {
      shiftClose: {
        ...shiftClose,
        umkmName: umkm.name,
        closedByName: ctx.user.fullName,
        studentSalesRupiah: Number(shiftClose.studentSalesRupiah),
        expectedCashRupiah: Number(shiftClose.expectedCashRupiah),
        actualCashRupiah: Number(shiftClose.actualCashRupiah),
        discrepancyRupiah: Number(shiftClose.discrepancyRupiah),
      },
    }
  })
}
