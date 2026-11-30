import crypto from 'node:crypto'
import type {
  InMemoryPondokStore,
  StudentPinRecord,
  TopupRecord,
  UmkmTransactionRecord,
} from '@pondok/db'
import { formatRupiah, getWibDateKey, type SimulatedBank } from '@pondok/shared'
import { verifyStudentBiometricCredential } from './biometric'
import { postJournal } from './ledger'
import { enqueueWhatsappMessage } from './phase3'
import { verifyStudentPin } from './pin'

const RUNTIME_BANK_WEBHOOK_SECRET = crypto.randomBytes(32).toString('hex')
const POS_VOID_WINDOW_MS = 5 * 60 * 1000

function getBankWebhookSecret(): string {
  const configured = process.env.BANK_WEBHOOK_SECRET?.trim()
  return configured && configured.length > 0 ? configured : RUNTIME_BANK_WEBHOOK_SECRET
}

export function signBankWebhookPayload(rawPayload: string): string {
  return crypto
    .createHmac('sha256', getBankWebhookSecret())
    .update(rawPayload)
    .digest('hex')
}

export function verifyBankWebhookSignature(rawPayload: string, signatureHex: string): boolean {
  if (!signatureHex || !/^[a-f0-9]{64}$/i.test(signatureHex)) return false
  const expected = Buffer.from(signBankWebhookPayload(rawPayload), 'hex')
  const received = Buffer.from(signatureHex.toLowerCase(), 'hex')
  if (expected.length !== received.length) return false
  return crypto.timingSafeEqual(expected, received)
}

export function generateUniqueVaNumber(store: InMemoryPondokStore, nis: string): string {
  const digits = nis.replace(/\D/g, '')
  const baseSuffix = digits.slice(-8).padStart(8, '0')
  const firstCandidate = `8810${baseSuffix}`
  const existingVas = new Set(Array.from(store.students.values()).map((s) => s.vaNumber))
  if (!existingVas.has(firstCandidate)) {
    return firstCandidate
  }
  for (let i = 0; i < 50; i++) {
    const randomSuffix = crypto.randomInt(10_000_000, 99_999_999).toString()
    const candidate = `8810${randomSuffix}`
    if (!existingVas.has(candidate)) {
      return candidate
    }
  }
  throw new Error('Gagal membuat nomor Virtual Account unik')
}

export function processBankVaWebhook(
  store: InMemoryPondokStore,
  input: {
    providerRef: string
    vaNumber: string
    bankCode: SimulatedBank
    amountRupiah: bigint
    status: 'SETTLEMENT' | 'FAILED' | 'EXPIRED'
    senderNote?: string
    triggeredByUserId?: string
  },
): {
  deduplicated: boolean
  topup: TopupRecord | null
  webhookStatus: string
} {
  const existingEvent = Array.from(store.bankWebhookEvents.values()).find(
    (ev) => ev.providerRef === input.providerRef,
  )
  if (existingEvent) {
    const existingTopup = existingEvent.topupId ? store.topups.get(existingEvent.topupId) ?? null : null
    return {
      deduplicated: true,
      topup: existingTopup,
      webhookStatus: existingEvent.status,
    }
  }

  const student = Array.from(store.students.values()).find((s) => s.vaNumber === input.vaNumber)
  if (!student) {
    throw new Error(`Nomor VA ${input.vaNumber} tidak terdaftar pada santri manapun`)
  }
  if (student.status !== 'AKTIF') {
    throw new Error(`Santri pemilik VA berstatus ${student.status}, transfer ditolak`)
  }
  if (input.amountRupiah <= 0n) {
    throw new Error('Nominal transfer VA harus lebih dari 0')
  }

  const now = new Date().toISOString()

  if (input.status !== 'SETTLEMENT') {
    const eventId = `wh_${crypto.randomUUID()}`
    const topupId = `top_${crypto.randomUUID()}`
    const failedTopup: TopupRecord = {
      id: topupId,
      idempotencyKey: `va_wh_${input.providerRef}`,
      studentId: student.id,
      type: 'TRANSFER_VA',
      amountRupiah: input.amountRupiah,
      uniqueCode: 0,
      totalTransferRupiah: input.amountRupiah,
      status: 'DITOLAK',
      bankAccountId: 'acc_bank_bsi',
      bankMutationRef: `${input.bankCode}-${input.providerRef}`,
      proofNote: input.senderNote ?? `Notifikasi API ${input.bankCode} VA ${input.vaNumber}`,
      rejectionReason: `Transfer bank berstatus ${input.status}`,
      requiresMakerChecker: false,
      createdByUserId: input.triggeredByUserId ?? 'usr_system_bank_api',
      checkedByUserId: 'usr_system_bank_api',
      journalId: null,
      receiptNo: null,
      createdAt: now,
      verifiedAt: now,
    }
    store.topups.set(failedTopup.id, failedTopup)
    store.bankWebhookEvents.set(eventId, {
      id: eventId,
      providerRef: input.providerRef,
      vaNumber: input.vaNumber,
      bankCode: input.bankCode,
      amountRupiah: input.amountRupiah,
      status: input.status,
      topupId: failedTopup.id,
      processedAt: now,
    })
    return { deduplicated: false, topup: failedTopup, webhookStatus: input.status }
  }

  const topupId = `top_${crypto.randomUUID()}`
  const { journal } = postJournal(store, {
    idempotencyKey: `jrn_va_${input.providerRef}`,
    referenceType: 'TOPUP_TRANSFER_VA',
    referenceId: topupId,
    description: `Transfer VA ${input.bankCode} (${input.vaNumber}) — ${student.fullName}`,
    createdByUserId: input.triggeredByUserId ?? 'usr_system_bank_api',
    approvedByUserId: 'usr_system_bank_api',
    entries: [
      { accountId: 'acc_bank_bsi', direction: 'DEBIT', amountRupiah: input.amountRupiah },
      { accountId: student.ledgerAccountId, direction: 'KREDIT', amountRupiah: input.amountRupiah },
    ],
  })

  const receiptNo = `VA-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(100000, 999999)}`
  const topup: TopupRecord = {
    id: topupId,
    idempotencyKey: `va_wh_${input.providerRef}`,
    studentId: student.id,
    type: 'TRANSFER_VA',
    amountRupiah: input.amountRupiah,
    uniqueCode: 0,
    totalTransferRupiah: input.amountRupiah,
    status: 'TERVERIFIKASI',
    bankAccountId: 'acc_bank_bsi',
    bankMutationRef: `${input.bankCode}-${input.providerRef}`,
    proofNote:
      input.senderNote ?? `Transfer otomatis ${input.bankCode} ke VA ${input.vaNumber}`,
    rejectionReason: null,
    requiresMakerChecker: false,
    createdByUserId: input.triggeredByUserId ?? 'usr_system_bank_api',
    checkedByUserId: 'usr_system_bank_api',
    journalId: journal.id,
    receiptNo,
    createdAt: now,
    verifiedAt: now,
  }

  store.topups.set(topup.id, topup)
  const eventId = `wh_${crypto.randomUUID()}`
  store.bankWebhookEvents.set(eventId, {
    id: eventId,
    providerRef: input.providerRef,
    vaNumber: input.vaNumber,
    bankCode: input.bankCode,
    amountRupiah: input.amountRupiah,
    status: 'SETTLEMENT',
    topupId: topup.id,
    processedAt: now,
  })

  const studentAccAfter = store.ledgerAccounts.get(student.ledgerAccountId)
  enqueueWhatsappMessage(store, {
    studentId: student.id,
    eventType: 'TOPUP_VA_MASUK',
    messageText: `[Pondok TRX] Assalamu'alaikum, dana top-up VA ${input.bankCode} sebesar ${formatRupiah(input.amountRupiah)} untuk ananda ${student.fullName} telah masuk. Saldo saat ini: ${formatRupiah(studentAccAfter?.balanceRupiah ?? 0n)}.`,
  })

  return { deduplicated: false, topup, webhookStatus: 'SETTLEMENT' }
}

export function getStudentDailySpentWib(
  store: InMemoryPondokStore,
  studentId: string,
  now: Date = new Date(),
): bigint {
  const todayKey = getWibDateKey(now)
  let total = 0n
  for (const tx of store.umkmTransactions.values()) {
    if (tx.studentId !== studentId) continue
    if (tx.status !== 'SELESAI') continue
    if (getWibDateKey(tx.createdAt) === todayKey) {
      total += tx.amountRupiah
    }
  }
  return total
}

export interface PosCheckoutResult {
  deduplicated: boolean
  transaction: UmkmTransactionRecord
  remainingBalanceRupiah: bigint
  remainingDailyLimitRupiah: bigint
}

export class PosDomainError extends Error {
  statusCode: number
  code: string
  constructor(message: string, statusCode: number, code: string) {
    super(message)
    this.statusCode = statusCode
    this.code = code
  }
}

export function executeUmkmPurchase(
  store: InMemoryPondokStore,
  input: {
    umkmId: string
    studentId: string
    amountRupiah: bigint
    pin: string
    itemNote?: string
    cashierUserId: string
    idempotencyKey: string
    now?: Date
  },
): PosCheckoutResult {
  const existingTx = Array.from(store.umkmTransactions.values()).find(
    (t) => t.idempotencyKey === input.idempotencyKey,
  )
  if (existingTx) {
    const student = store.students.get(existingTx.studentId)
    const acc = student ? store.ledgerAccounts.get(student.ledgerAccountId) : undefined
    const spent = getStudentDailySpentWib(store, existingTx.studentId, input.now)
    const remainingLimit =
      student && student.dailyLimitRupiah > spent ? student.dailyLimitRupiah - spent : 0n
    return {
      deduplicated: true,
      transaction: existingTx,
      remainingBalanceRupiah: acc?.balanceRupiah ?? 0n,
      remainingDailyLimitRupiah: remainingLimit,
    }
  }

  const umkm = store.umkmMerchants.get(input.umkmId)
  if (!umkm) {
    throw new PosDomainError('Unit UMKM tidak ditemukan', 404, 'UMKM_NOT_FOUND')
  }
  const student = store.students.get(input.studentId)
  if (!student) {
    throw new PosDomainError('Santri tidak ditemukan', 404, 'STUDENT_NOT_FOUND')
  }
  if (student.status !== 'AKTIF') {
    throw new PosDomainError(
      `Santri berstatus ${student.status}, transaksi diblokir`,
      400,
      'STUDENT_INACTIVE',
    )
  }
  if (input.amountRupiah <= 0n) {
    throw new PosDomainError('Nominal transaksi harus lebih dari Rp 0', 400, 'INVALID_AMOUNT')
  }

  const pinRecord: StudentPinRecord | undefined = store.studentPins.get(student.id)
  if (!pinRecord) {
    throw new PosDomainError(
      'Santri belum memiliki PIN. Terbitkan PIN awal di loket keuangan dulu.',
      400,
      'PIN_NOT_ISSUED',
    )
  }
  if (pinRecord.isLocked) {
    throw new PosDomainError(
      'PIN santri sedang terkunci (salah 3x atau menunggu reset). Hubungi Wali Kelas & Staf Keuangan.',
      423,
      'PIN_LOCKED',
    )
  }

  const pinValid = verifyStudentPin(student.id, input.pin, pinRecord.pinHmac)
  if (!pinValid) {
    pinRecord.failedAttempts += 1
    if (pinRecord.failedAttempts >= 3) {
      pinRecord.isLocked = true
      throw new PosDomainError(
        'PIN salah 3 kali — PIN otomatis dikunci demi keamanan. Ajukan reset via Wali Kelas.',
        423,
        'PIN_LOCKED_ON_ATTEMPT',
      )
    }
    const sisa = 3 - pinRecord.failedAttempts
    throw new PosDomainError(`PIN salah. Sisa percobaan: ${sisa} kali.`, 401, 'PIN_INVALID')
  }

  // PIN benar -> reset hitungan salah
  pinRecord.failedAttempts = 0

  return finalizeAuthorizedUmkmPurchase(store, {
    umkmId: umkm.id,
    studentId: student.id,
    amountRupiah: input.amountRupiah,
    itemNote: input.itemNote,
    cashierUserId: input.cashierUserId,
    idempotencyKey: input.idempotencyKey,
    authMethodLabel: 'PIN 4-Digit',
    now: input.now,
  })
}

export function executeUmkmBiometricPurchase(
  store: InMemoryPondokStore,
  input: {
    terminalId: string
    umkmId: string
    studentId: string
    amountRupiah: bigint
    challengeId: string
    credentialId: string
    tokenSecret?: string
    clientDataJsonBase64?: string
    authenticatorDataBase64?: string
    signatureBase64?: string
    itemNote?: string
    cashierUserId: string
    idempotencyKey: string
    now?: Date
  },
): PosCheckoutResult {
  const existingTx = Array.from(store.umkmTransactions.values()).find(
    (t) => t.idempotencyKey === input.idempotencyKey,
  )
  if (existingTx) {
    const student = store.students.get(existingTx.studentId)
    const acc = student ? store.ledgerAccounts.get(student.ledgerAccountId) : undefined
    const spent = getStudentDailySpentWib(store, existingTx.studentId, input.now)
    const remainingLimit =
      student && student.dailyLimitRupiah > spent ? student.dailyLimitRupiah - spent : 0n
    return {
      deduplicated: true,
      transaction: existingTx,
      remainingBalanceRupiah: acc?.balanceRupiah ?? 0n,
      remainingDailyLimitRupiah: remainingLimit,
    }
  }

  const umkm = store.umkmMerchants.get(input.umkmId)
  if (!umkm) {
    throw new PosDomainError('Unit UMKM tidak ditemukan', 404, 'UMKM_NOT_FOUND')
  }
  const student = store.students.get(input.studentId)
  if (!student) {
    throw new PosDomainError('Santri tidak ditemukan', 404, 'STUDENT_NOT_FOUND')
  }
  if (student.status !== 'AKTIF') {
    throw new PosDomainError(
      `Santri berstatus ${student.status}, transaksi diblokir`,
      400,
      'STUDENT_INACTIVE',
    )
  }
  if (input.amountRupiah <= 0n) {
    throw new PosDomainError('Nominal transaksi harus lebih dari Rp 0', 400, 'INVALID_AMOUNT')
  }

  let verifiedMethod: string
  try {
    const res = verifyStudentBiometricCredential(store, {
      terminalId: input.terminalId,
      studentId: student.id,
      challengeId: input.challengeId,
      credentialId: input.credentialId,
      tokenSecret: input.tokenSecret,
      clientDataJsonBase64: input.clientDataJsonBase64,
      authenticatorDataBase64: input.authenticatorDataBase64,
      signatureBase64: input.signatureBase64,
    })
    verifiedMethod = res.biometric.method
  } catch (e) {
    throw new PosDomainError(
      e instanceof Error ? e.message : 'Verifikasi biometrik gagal',
      401,
      'BIOMETRIC_INVALID',
    )
  }

  return finalizeAuthorizedUmkmPurchase(store, {
    umkmId: umkm.id,
    studentId: student.id,
    amountRupiah: input.amountRupiah,
    itemNote: input.itemNote,
    cashierUserId: input.cashierUserId,
    idempotencyKey: input.idempotencyKey,
    authMethodLabel: `Biometrik (${verifiedMethod})`,
    now: input.now,
  })
}

function finalizeAuthorizedUmkmPurchase(
  store: InMemoryPondokStore,
  input: {
    umkmId: string
    studentId: string
    amountRupiah: bigint
    itemNote?: string
    cashierUserId: string
    idempotencyKey: string
    authMethodLabel: string
    now?: Date
  },
): PosCheckoutResult {
  const umkm = store.umkmMerchants.get(input.umkmId)!
  const student = store.students.get(input.studentId)!

  const nowDate = input.now ?? new Date()
  const spentToday = getStudentDailySpentWib(store, student.id, nowDate)
  if (spentToday + input.amountRupiah > student.dailyLimitRupiah) {
    const remaining =
      student.dailyLimitRupiah > spentToday ? student.dailyLimitRupiah - spentToday : 0n
    throw new PosDomainError(
      `Melebihi batas jajan harian (sisa jatah hari ini: Rp ${Number(remaining).toLocaleString('id-ID')})`,
      400,
      'DAILY_LIMIT_EXCEEDED',
    )
  }

  const studentAcc = store.ledgerAccounts.get(student.ledgerAccountId)
  if (!studentAcc || studentAcc.balanceRupiah < input.amountRupiah) {
    throw new PosDomainError('Saldo dompet santri tidak mencukupi', 400, 'INSUFFICIENT_BALANCE')
  }

  const txId = `txu_${crypto.randomUUID()}`
  const { journal } = postJournal(store, {
    idempotencyKey: `jrn_pos_${input.idempotencyKey}`,
    referenceType: 'UMKM_POS',
    referenceId: txId,
    description: `Belanja ${umkm.name} — ${student.fullName} (${student.nis}) [${input.authMethodLabel}]`,
    reason: input.itemNote ?? null,
    createdByUserId: input.cashierUserId,
    entries: [
      { accountId: student.ledgerAccountId, direction: 'DEBIT', amountRupiah: input.amountRupiah },
      { accountId: umkm.ledgerAccountId, direction: 'KREDIT', amountRupiah: input.amountRupiah },
    ],
  })

  const createdAt = nowDate.toISOString()
  const voidDeadlineAt = new Date(nowDate.getTime() + POS_VOID_WINDOW_MS).toISOString()
  const receiptNo = `STR-${createdAt.slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(100000, 999999)}`

  const tx: UmkmTransactionRecord = {
    id: txId,
    idempotencyKey: input.idempotencyKey,
    umkmId: umkm.id,
    studentId: student.id,
    amountRupiah: input.amountRupiah,
    itemNote: input.itemNote ?? null,
    status: 'SELESAI',
    receiptNo,
    journalId: journal.id,
    cashierUserId: input.cashierUserId,
    voidDeadlineAt,
    voidedAt: null,
    voidedByUserId: null,
    voidReason: null,
    voidJournalId: null,
    createdAt,
  }
  store.umkmTransactions.set(tx.id, tx)

  const newSpentToday = spentToday + input.amountRupiah
  const remainingDailyLimitRupiah =
    student.dailyLimitRupiah > newSpentToday ? student.dailyLimitRupiah - newSpentToday : 0n

  if (input.amountRupiah > store.policy.largeTransactionThresholdRupiah) {
    enqueueWhatsappMessage(store, {
      studentId: student.id,
      eventType: 'TRANSAKSI_BESAR',
      messageText: `[Pondok TRX] Info transaksi besar: ananda ${student.fullName} berbelanja di ${umkm.name} sebesar ${formatRupiah(input.amountRupiah)} (${input.authMethodLabel}). Sisa saldo: ${formatRupiah(studentAcc.balanceRupiah)}. Struk: ${receiptNo}.`,
    })
  }

  return {
    deduplicated: false,
    transaction: tx,
    remainingBalanceRupiah: studentAcc.balanceRupiah,
    remainingDailyLimitRupiah,
  }
}

export function voidUmkmPurchase(
  store: InMemoryPondokStore,
  input: {
    transactionId: string
    reason: string
    actorUserId: string
    now?: Date
  },
): UmkmTransactionRecord {
  const tx = store.umkmTransactions.get(input.transactionId)
  if (!tx) {
    throw new PosDomainError('Transaksi UMKM tidak ditemukan', 404, 'TX_NOT_FOUND')
  }
  if (tx.status !== 'SELESAI') {
    throw new PosDomainError('Transaksi ini sudah dibatalkan (void)', 409, 'ALREADY_VOIDED')
  }

  const nowDate = input.now ?? new Date()
  if (nowDate.getTime() > new Date(tx.voidDeadlineAt).getTime()) {
    throw new PosDomainError(
      'Batas waktu pembatalan cepat (5 menit) sudah lewat. Gunakan menu Koreksi Jurnal (2 orang) di Ledger.',
      400,
      'VOID_WINDOW_EXPIRED',
    )
  }

  const umkm = store.umkmMerchants.get(tx.umkmId)
  const student = store.students.get(tx.studentId)
  if (!umkm || !student) {
    throw new PosDomainError('Data UMKM atau santri tidak lengkap', 404, 'MASTER_NOT_FOUND')
  }

  const { journal: voidJournal } = postJournal(store, {
    idempotencyKey: `jrn_void_${tx.id}`,
    referenceType: 'UMKM_POS_VOID',
    referenceId: tx.id,
    description: `Pembatalan transaksi ${tx.receiptNo} (${umkm.name})`,
    reason: input.reason.trim(),
    createdByUserId: input.actorUserId,
    approvedByUserId: input.actorUserId,
    reversalOfJournalId: tx.journalId,
    entries: [
      { accountId: umkm.ledgerAccountId, direction: 'DEBIT', amountRupiah: tx.amountRupiah },
      { accountId: student.ledgerAccountId, direction: 'KREDIT', amountRupiah: tx.amountRupiah },
    ],
  })

  tx.status = 'DIBATALKAN'
  tx.voidedAt = nowDate.toISOString()
  tx.voidedByUserId = input.actorUserId
  tx.voidReason = input.reason.trim()
  tx.voidJournalId = voidJournal.id
  return tx
}
