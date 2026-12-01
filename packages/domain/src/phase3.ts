import crypto from 'node:crypto'
import type {
  CollectiveContributionRecord,
  CollectiveFundRecord,
  CollectiveWithdrawalRecord,
  InMemoryPondokStore,
  PosShiftCloseRecord,
  UmkmSettlementRecord,
  WhatsappOutboxRecord,
} from '@pondok/db'
import {
  formatRupiah,
  getWibDateKey,
  type SettlementChannel,
  type SettlementPickupSchedule,
} from '@pondok/shared'
import { postJournal } from './ledger'
import { verifyStudentPin } from './pin'
import { getStudentDailySpentWib } from './pos'

export const CASH_PICKUP_TIMEOUT_MS = 30 * 60 * 1000

export function enqueueWhatsappMessage(
  store: InMemoryPondokStore,
  input: {
    studentId: string
    eventType: string
    messageText: string
  },
): WhatsappOutboxRecord | null {
  const student = store.students.get(input.studentId)
  if (!student) return null
  const guardian = store.guardians.get(student.guardianId)
  if (!guardian) return null

  const rec: WhatsappOutboxRecord = {
    id: `wa_${crypto.randomUUID()}`,
    studentId: student.id,
    guardianId: guardian.id,
    guardianName: guardian.fullName,
    whatsappNumber: guardian.whatsappNumber,
    eventType: input.eventType,
    messageText: input.messageText,
    status: 'TERJADWAL',
    attempts: 0,
    lastError: null,
    createdAt: new Date().toISOString(),
    sentAt: null,
  }
  store.whatsappOutbox.push(rec)
  return rec
}

export function processWhatsappOutboxBatch(
  store: InMemoryPondokStore,
  ids?: string[],
): { processedCount: number; sentCount: number } {
  const idSet = ids && ids.length > 0 ? new Set(ids) : null
  let processedCount = 0
  let sentCount = 0
  const now = new Date().toISOString()

  for (const item of store.whatsappOutbox) {
    if (item.status !== 'TERJADWAL') continue
    if (idSet && !idSet.has(item.id)) continue
    processedCount += 1
    item.attempts += 1
    item.status = 'TERKIRIM_SIMULASI'
    item.sentAt = now
    item.lastError = null
    sentCount += 1
  }

  return { processedCount, sentCount }
}

export function sweepExpiredCashSettlements(
  store: InMemoryPondokStore,
  now: Date = new Date(),
): UmkmSettlementRecord[] {
  const expired: UmkmSettlementRecord[] = []
  const nowMs = now.getTime()

  for (const s of store.umkmSettlements.values()) {
    if (
      s.status === 'SIAP_DIAMBIL' &&
      s.channel === 'KAS_PONDOK' &&
      s.pickupExpiresAt &&
      nowMs > new Date(s.pickupExpiresAt).getTime()
    ) {
      s.status = 'KADALUWARSA'
      s.rejectionReason =
        'Batas waktu pengambilan tunai 30 menit terlewati — pengajuan otomatis gagal, silakan ajukan ulang.'
      expired.push(s)
    }
  }
  return expired
}

export function requestUmkmSettlement(
  store: InMemoryPondokStore,
  input: {
    umkmId: string
    amountRupiah: bigint
    channel: SettlementChannel
    pickupSchedule?: SettlementPickupSchedule
    note?: string
    requestedByUserId: string
    now?: Date
  },
): UmkmSettlementRecord {
  const now = input.now ?? new Date()
  sweepExpiredCashSettlements(store, now)

  const umkm = store.umkmMerchants.get(input.umkmId)
  if (!umkm) throw new Error('Unit UMKM tidak ditemukan')
  if (input.amountRupiah <= 0n) throw new Error('Nominal pencairan harus lebih dari Rp 0')

  const acc = store.ledgerAccounts.get(umkm.ledgerAccountId)
  if (!acc || acc.balanceRupiah < input.amountRupiah) {
    throw new Error(
      `Saldo Hak UMKM ${umkm.name} (${formatRupiah(acc?.balanceRupiah ?? 0n)}) tidak mencukupi untuk dicairkan`,
    )
  }

  const reservedTotal = Array.from(store.umkmSettlements.values())
    .filter((s) => s.umkmId === umkm.id && (s.status === 'MENUNGGU' || s.status === 'SIAP_DIAMBIL'))
    .reduce((sum, s) => sum + s.amountRupiah, 0n)

  if (reservedTotal + input.amountRupiah > acc.balanceRupiah) {
    throw new Error(
      'Total pengajuan pencairan aktif/menunggu ditambah pengajuan ini melebihi saldo Hak UMKM tersedia',
    )
  }

  const resolvedSchedule: SettlementPickupSchedule =
    input.channel === 'REKENING_BANK'
      ? 'TRANSFER_LANGSUNG'
      : input.pickupSchedule ?? 'AMBIL_SEKARANG_30_MENIT'

  const settlementNo = `STL-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(100000, 999999)}`
  const rec: UmkmSettlementRecord = {
    id: `stl_${crypto.randomUUID()}`,
    settlementNo,
    umkmId: umkm.id,
    amountRupiah: input.amountRupiah,
    channel: input.channel,
    pickupSchedule: resolvedSchedule,
    digitalVoucherCode: null,
    pickupExpiresAt: null,
    note: input.note?.trim() || null,
    status: 'MENUNGGU',
    requestedByUserId: input.requestedByUserId,
    approvedByUserId: null,
    cashHandedOverByUserId: null,
    cashHandedOverAt: null,
    rejectionReason: null,
    journalId: null,
    createdAt: now.toISOString(),
    decidedAt: null,
  }
  store.umkmSettlements.set(rec.id, rec)
  return rec
}

export function approveUmkmSettlement(
  store: InMemoryPondokStore,
  input: {
    settlementId: string
    approvedByUserId: string
    now?: Date
  },
): UmkmSettlementRecord {
  const nowDate = input.now ?? new Date()
  sweepExpiredCashSettlements(store, nowDate)

  const settlement = store.umkmSettlements.get(input.settlementId)
  if (!settlement) throw new Error('Pengajuan pencairan UMKM tidak ditemukan')
  if (settlement.status !== 'MENUNGGU') {
    throw new Error(`Pengajuan pencairan sudah berstatus ${settlement.status}`)
  }
  if (settlement.requestedByUserId === input.approvedByUserId) {
    throw new Error('Pencairan Hak UMKM wajib disetujui oleh orang kedua yang berbeda (maker-checker)')
  }

  const umkm = store.umkmMerchants.get(settlement.umkmId)
  if (!umkm) throw new Error('Unit UMKM tidak ditemukan')

  const nowIso = nowDate.toISOString()

  // Transfer Bank: tidak terikat jam loket maupun batas 30 menit -> langsung cair
  if (settlement.channel === 'REKENING_BANK') {
    const { journal } = postJournal(store, {
      idempotencyKey: `jrn_stl_${settlement.id}`,
      referenceType: 'UMKM_SETTLEMENT',
      referenceId: settlement.id,
      description: `Transfer Pencairan Hak UMKM ${umkm.name} (${settlement.settlementNo})`,
      reason: settlement.note,
      createdByUserId: settlement.requestedByUserId,
      approvedByUserId: input.approvedByUserId,
      entries: [
        {
          accountId: umkm.ledgerAccountId,
          direction: 'DEBIT',
          amountRupiah: settlement.amountRupiah,
        },
        {
          accountId: 'acc_bank_bsi',
          direction: 'KREDIT',
          amountRupiah: settlement.amountRupiah,
        },
      ],
    })

    settlement.status = 'DISETUJUI'
    settlement.approvedByUserId = input.approvedByUserId
    settlement.digitalVoucherCode = `TRF-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
    settlement.pickupExpiresAt = null
    settlement.journalId = journal.id
    settlement.decidedAt = nowIso
    settlement.cashHandedOverByUserId = input.approvedByUserId
    settlement.cashHandedOverAt = nowIso
    return settlement
  }

  // Cash Loket: cek ketersediaan kas tunai loket (termasuk yang sedang menunggu diambil), lalu kunci slot 30 menit
  const kasAcc = store.ledgerAccounts.get('acc_kas_pondok')
  const reservedCash = Array.from(store.umkmSettlements.values())
    .filter((s) => s.status === 'SIAP_DIAMBIL' && s.channel === 'KAS_PONDOK')
    .reduce((sum, s) => sum + s.amountRupiah, 0n)
  if (!kasAcc || kasAcc.balanceRupiah < reservedCash + settlement.amountRupiah) {
    throw new Error(
      `Kas Tunai Loket (${formatRupiah(kasAcc?.balanceRupiah ?? 0n)}) belum mencukupi untuk penarikan tunai ini. Gunakan Transfer Bank atau tunggu setoran tunai loket.`,
    )
  }

  const umkmAcc = store.ledgerAccounts.get(umkm.ledgerAccountId)
  if (!umkmAcc || umkmAcc.balanceRupiah < settlement.amountRupiah) {
    throw new Error(`Saldo Hak UMKM ${umkm.name} tidak mencukupi`)
  }

  const expiryMinutes = Math.max(5, store.policy.cashSettlementExpiryMinutes || 30)
  settlement.status = 'SIAP_DIAMBIL'
  settlement.approvedByUserId = input.approvedByUserId
  settlement.digitalVoucherCode = `AMB-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
  settlement.decidedAt = nowIso
  settlement.pickupExpiresAt = new Date(nowDate.getTime() + expiryMinutes * 60 * 1000).toISOString()
  return settlement
}

export function handoverUmkmCashSettlement(
  store: InMemoryPondokStore,
  input: {
    settlementId: string
    handedOverByUserId: string
    pickupCode?: string
    now?: Date
  },
): UmkmSettlementRecord {
  const nowDate = input.now ?? new Date()
  sweepExpiredCashSettlements(store, nowDate)

  const settlement = store.umkmSettlements.get(input.settlementId)
  if (!settlement) throw new Error('Pengajuan pencairan UMKM tidak ditemukan')
  if (settlement.status === 'KADALUWARSA') {
    throw new Error(
      'Batas waktu ambil tunai 30 menit sudah habis (KADALUWARSA). Pengajuan otomatis gagal, silakan ajukan ulang.',
    )
  }
  if (settlement.status === 'DISETUJUI' && settlement.cashHandedOverAt) {
    throw new Error('Uang tunai pencairan ini sudah diserahkan sebelumnya')
  }
  if (settlement.status !== 'SIAP_DIAMBIL') {
    throw new Error(
      `Hanya pencairan berstatus SIAP_DIAMBIL yang dapat diserahkan uang tunainya (status saat ini: ${settlement.status})`,
    )
  }
  if (settlement.channel !== 'KAS_PONDOK') {
    throw new Error('Serah terima uang tunai hanya berlaku untuk jalur Cash Loket Pondok')
  }
  if (
    input.pickupCode?.trim() &&
    settlement.digitalVoucherCode &&
    input.pickupCode.trim().toUpperCase() !== settlement.digitalVoucherCode.toUpperCase()
  ) {
    throw new Error('Kode bukti digital dari HP UMKM tidak cocok')
  }

  const umkm = store.umkmMerchants.get(settlement.umkmId)
  if (!umkm) throw new Error('Unit UMKM tidak ditemukan')

  const { journal } = postJournal(store, {
    idempotencyKey: `jrn_stl_${settlement.id}`,
    referenceType: 'UMKM_SETTLEMENT',
    referenceId: settlement.id,
    description: `Pencairan Cash Loket Hak UMKM ${umkm.name} (${settlement.settlementNo})`,
    reason: settlement.note,
    createdByUserId: settlement.requestedByUserId,
    approvedByUserId: settlement.approvedByUserId ?? input.handedOverByUserId,
    entries: [
      {
        accountId: umkm.ledgerAccountId,
        direction: 'DEBIT',
        amountRupiah: settlement.amountRupiah,
      },
      {
        accountId: 'acc_kas_pondok',
        direction: 'KREDIT',
        amountRupiah: settlement.amountRupiah,
      },
    ],
  })

  settlement.status = 'DISETUJUI'
  settlement.journalId = journal.id
  settlement.cashHandedOverByUserId = input.handedOverByUserId
  settlement.cashHandedOverAt = nowDate.toISOString()
  return settlement
}

export function closeUmkmShift(
  store: InMemoryPondokStore,
  input: {
    umkmId: string
    closedByUserId: string
    actualCashRupiah: bigint
    note?: string
    now?: Date
  },
): PosShiftCloseRecord {
  const umkm = store.umkmMerchants.get(input.umkmId)
  if (!umkm) throw new Error('Unit UMKM tidak ditemukan')

  const nowDate = input.now ?? new Date()
  const todayKey = getWibDateKey(nowDate)

  let studentSalesCount = 0
  let studentSalesRupiah = 0n
  let voidCount = 0
  for (const tx of store.umkmTransactions.values()) {
    if (tx.umkmId !== umkm.id) continue
    if (getWibDateKey(tx.createdAt) !== todayKey) continue
    if (tx.status === 'SELESAI') {
      studentSalesCount += 1
      studentSalesRupiah += tx.amountRupiah
    } else {
      voidCount += 1
    }
  }

  let cashSalesCount = 0
  let expectedCashRupiah = 0n
  for (const cs of store.umkmCashSales.values()) {
    if (cs.umkmId !== umkm.id) continue
    if (getWibDateKey(cs.createdAt) !== todayKey) continue
    cashSalesCount += 1
    expectedCashRupiah += cs.amountRupiah
  }

  const record: PosShiftCloseRecord = {
    id: `shf_${crypto.randomUUID()}`,
    umkmId: umkm.id,
    shiftDateWib: todayKey,
    closedByUserId: input.closedByUserId,
    studentSalesCount,
    studentSalesRupiah,
    voidCount,
    cashSalesCount,
    expectedCashRupiah,
    actualCashRupiah: input.actualCashRupiah,
    discrepancyRupiah: input.actualCashRupiah - expectedCashRupiah,
    note: input.note?.trim() || null,
    closedAt: nowDate.toISOString(),
  }
  store.posShiftCloses.set(record.id, record)
  return record
}

export function createCollectiveFund(
  store: InMemoryPondokStore,
  input: {
    name: string
    description: string
    targetAmountPerStudentRupiah?: bigint
    targetClassId?: string | null
    createdByUserId: string
  },
): CollectiveFundRecord {
  const dup = Array.from(store.collectiveFunds.values()).find(
    (f) => f.name.toLowerCase() === input.name.trim().toLowerCase(),
  )
  if (dup) throw new Error(`Dompet kolektif "${input.name}" sudah ada`)

  if (input.targetClassId && !store.classes.has(input.targetClassId)) {
    throw new Error('Kelas sasaran tidak ditemukan')
  }

  const now = new Date().toISOString()
  const fundId = `kol_${crypto.randomUUID()}`
  const collectiveAccountId = `acc_kol_${fundId}`
  const advanceAccountId = `acc_umk_${fundId}`

  store.ledgerAccounts.set(collectiveAccountId, {
    id: collectiveAccountId,
    type: 'DOMPET_KOLEKTIF',
    ownerId: fundId,
    label: `Dompet Kolektif: ${input.name.trim()}`,
    balanceRupiah: 0n,
    createdAt: now,
  })
  store.ledgerAccounts.set(advanceAccountId, {
    id: advanceAccountId,
    type: 'UANG_MUKA_KEGIATAN',
    ownerId: fundId,
    label: `Uang Muka Kegiatan: ${input.name.trim()}`,
    balanceRupiah: 0n,
    createdAt: now,
  })

  const rec: CollectiveFundRecord = {
    id: fundId,
    name: input.name.trim(),
    description: input.description.trim(),
    targetAmountPerStudentRupiah: input.targetAmountPerStudentRupiah ?? 0n,
    targetClassId: input.targetClassId ?? null,
    collectiveAccountId,
    advanceAccountId,
    createdByUserId: input.createdByUserId,
    createdAt: now,
  }
  store.collectiveFunds.set(rec.id, rec)
  return rec
}

export function contributeToCollectiveFund(
  store: InMemoryPondokStore,
  input: {
    fundId: string
    source: 'KAS_PONDOK' | 'REKENING_BANK' | 'DOMPET_SANTRI'
    studentId?: string
    authMethod?: 'PIN_SANTRI' | 'TUNAI_LOKET' | 'ADMIN_POTONG'
    amountRupiah: bigint
    note: string
    actorUserId: string
  },
) {
  const fund = store.collectiveFunds.get(input.fundId)
  if (!fund) throw new Error('Dompet kolektif tidak ditemukan')

  let sourceAccountId: string
  let descSuffix: string = input.source
  let studentRefId: string | null = null

  if (input.source === 'DOMPET_SANTRI') {
    if (!input.studentId) throw new Error('Pilih santri sumber iuran dompet')
    const student = store.students.get(input.studentId)
    if (!student) throw new Error('Santri tidak ditemukan')
    if (student.status !== 'AKTIF') throw new Error(`Santri berstatus ${student.status}`)
    const spentToday = getStudentDailySpentWib(store, student.id)
    if (spentToday + input.amountRupiah > student.dailyLimitRupiah) {
      throw new Error('Melebihi batas transaksi harian santri')
    }
    sourceAccountId = student.ledgerAccountId
    descSuffix = `${student.fullName} (${student.nis})`
    studentRefId = student.id
  } else {
    sourceAccountId = input.source === 'KAS_PONDOK' ? 'acc_kas_pondok' : 'acc_bank_bsi'
    if (input.studentId) {
      const student = store.students.get(input.studentId)
      if (student) {
        studentRefId = student.id
        descSuffix = `${student.fullName} (${student.nis}) Tunai`
      }
    }
  }

  const posted = postJournal(store, {
    idempotencyKey: `jrn_kol_in_${fund.id}_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
    referenceType: 'COLLECTIVE_CONTRIBUTION',
    referenceId: fund.id,
    description: `Setoran ${fund.name} dari ${descSuffix}`,
    reason: input.note,
    createdByUserId: input.actorUserId,
    entries: [
      { accountId: sourceAccountId, direction: 'DEBIT', amountRupiah: input.amountRupiah },
      { accountId: fund.collectiveAccountId, direction: 'KREDIT', amountRupiah: input.amountRupiah },
    ],
  })

  const contribution: CollectiveContributionRecord = {
    id: `kcon_${crypto.randomUUID()}`,
    fundId: fund.id,
    studentId: studentRefId,
    source: input.source,
    authMethod:
      input.authMethod ?? (input.source === 'DOMPET_SANTRI' ? 'ADMIN_POTONG' : 'TUNAI_LOKET'),
    amountRupiah: input.amountRupiah,
    note: input.note.trim(),
    journalId: posted.journal.id,
    recordedByUserId: input.actorUserId,
    createdAt: posted.journal.createdAt,
  }
  store.collectiveContributions.push(contribution)

  if (studentRefId) {
    const stu = store.students.get(studentRefId)
    if (stu) {
      enqueueWhatsappMessage(store, {
        studentId: stu.id,
        eventType: 'IURAN_KEGIATAN',
        messageText: `[Pondok TRX] Assalamu'alaikum, pembayaran iuran "${fund.name}" untuk ananda ${stu.fullName} sebesar ${formatRupiah(input.amountRupiah)} telah tercatat (${contribution.authMethod === 'PIN_SANTRI' ? 'Potong Dompet + PIN Santri' : 'Tunai'}).`,
      })
    }
  }

  return { ...posted, contribution }
}

export function payCollectiveFundWithStudentPin(
  store: InMemoryPondokStore,
  input: {
    fundId: string
    studentId: string
    amountRupiah: bigint
    pin: string
    note?: string
    actorUserId: string
  },
) {
  const fund = store.collectiveFunds.get(input.fundId)
  if (!fund) throw new Error('Dompet kolektif tidak ditemukan')

  const student = store.students.get(input.studentId)
  if (!student) throw new Error('Santri tidak ditemukan')
  if (student.status !== 'AKTIF') throw new Error(`Santri berstatus ${student.status}`)

  const pinRecord = store.studentPins.get(student.id)
  if (!pinRecord) {
    throw new Error('Santri belum memiliki PIN aktif. Aktifkan PIN terlebih dahulu.')
  }
  if (pinRecord.isLocked) {
    throw new Error('PIN santri sedang TERKUNCI karena salah 3 kali. Ajukan reset PIN dulu.')
  }

  if (!verifyStudentPin(student.id, input.pin, pinRecord.pinHmac)) {
    pinRecord.failedAttempts += 1
    if (pinRecord.failedAttempts >= 3) {
      pinRecord.isLocked = true
      throw new Error('PIN salah 3 kali berturut-turut. PIN santri kini TERKUNCI.')
    }
    throw new Error(`PIN santri tidak cocok. Sisa percobaan: ${3 - pinRecord.failedAttempts}x.`)
  }

  pinRecord.failedAttempts = 0

  return contributeToCollectiveFund(store, {
    fundId: fund.id,
    source: 'DOMPET_SANTRI',
    studentId: student.id,
    authMethod: 'PIN_SANTRI',
    amountRupiah: input.amountRupiah,
    note: input.note?.trim() || `Bayar iuran ${fund.name} via PIN Santri`,
    actorUserId: input.actorUserId,
  })
}

export function requestCollectiveWithdrawal(
  store: InMemoryPondokStore,
  input: {
    fundId: string
    channel: 'KAS_PONDOK' | 'REKENING_BANK'
    amountRupiah: bigint
    recipientName: string
    note: string
    requestedByUserId: string
  },
): CollectiveWithdrawalRecord {
  const fund = store.collectiveFunds.get(input.fundId)
  if (!fund) throw new Error('Dompet kolektif tidak ditemukan')
  if (input.amountRupiah <= 0n) throw new Error('Nominal penarikan harus lebih dari Rp 0')

  const colAcc = store.ledgerAccounts.get(fund.collectiveAccountId)
  const advAcc = store.ledgerAccounts.get(fund.advanceAccountId)
  const currentCol = colAcc?.balanceRupiah ?? 0n
  const currentAdv = advAcc?.balanceRupiah ?? 0n
  const pendingTotal = Array.from(store.collectiveWithdrawals.values())
    .filter((w) => w.fundId === fund.id && w.status === 'MENUNGGU_KEUANGAN')
    .reduce((sum, w) => sum + w.amountRupiah, 0n)

  const available = currentCol - currentAdv - pendingTotal
  if (input.amountRupiah > available) {
    throw new Error(
      `Saldo dompet kegiatan tersedia (${formatRupiah(available < 0n ? 0n : available)}) tidak mencukupi`,
    )
  }

  const now = new Date()
  const rec: CollectiveWithdrawalRecord = {
    id: `kwdr_${crypto.randomUUID()}`,
    withdrawalNo: `KGT-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(100000, 999999)}`,
    fundId: fund.id,
    channel: input.channel,
    amountRupiah: input.amountRupiah,
    recipientName: input.recipientName.trim(),
    note: input.note.trim(),
    status: 'MENUNGGU_KEUANGAN',
    requestedByUserId: input.requestedByUserId,
    approvedByUserId: null,
    completedByUserId: null,
    rejectionReason: null,
    journalId: null,
    createdAt: now.toISOString(),
    disbursedAt: null,
    completedAt: null,
  }
  store.collectiveWithdrawals.set(rec.id, rec)
  return rec
}

export function approveCollectiveWithdrawal(
  store: InMemoryPondokStore,
  input: {
    fundId: string
    withdrawalId: string
    approvedByUserId: string
  },
): CollectiveWithdrawalRecord {
  const fund = store.collectiveFunds.get(input.fundId)
  if (!fund) throw new Error('Dompet kolektif tidak ditemukan')

  const w = store.collectiveWithdrawals.get(input.withdrawalId)
  if (!w || w.fundId !== fund.id) throw new Error('Pengajuan penarikan dana tidak ditemukan')
  if (w.status !== 'MENUNGGU_KEUANGAN') {
    throw new Error(`Pengajuan penarikan sudah berstatus ${w.status}`)
  }

  const colAcc = store.ledgerAccounts.get(fund.collectiveAccountId)
  const advAcc = store.ledgerAccounts.get(fund.advanceAccountId)
  const available = (colAcc?.balanceRupiah ?? 0n) - (advAcc?.balanceRupiah ?? 0n)
  if (w.amountRupiah > available) {
    throw new Error('Saldo dompet kegiatan tidak mencukupi untuk mencairkan penarikan ini')
  }

  const sourceAcc = w.channel === 'KAS_PONDOK' ? 'acc_kas_pondok' : 'acc_bank_bsi'
  const { journal } = postJournal(store, {
    idempotencyKey: `jrn_kwdr_${w.id}`,
    referenceType: 'COLLECTIVE_DISBURSEMENT',
    referenceId: fund.id,
    description: `Pencairan ${fund.name} (${w.withdrawalNo}) ke ${w.recipientName}`,
    reason: w.note,
    createdByUserId: w.requestedByUserId,
    approvedByUserId: input.approvedByUserId,
    entries: [
      { accountId: fund.collectiveAccountId, direction: 'DEBIT', amountRupiah: w.amountRupiah },
      { accountId: sourceAcc, direction: 'KREDIT', amountRupiah: w.amountRupiah },
    ],
  })

  w.status = 'DICAIRKAN'
  w.approvedByUserId = input.approvedByUserId
  w.journalId = journal.id
  w.disbursedAt = new Date().toISOString()
  return w
}

export function completeCollectiveWithdrawal(
  store: InMemoryPondokStore,
  input: {
    fundId: string
    withdrawalId: string
    completedByUserId: string
  },
): CollectiveWithdrawalRecord {
  const w = store.collectiveWithdrawals.get(input.withdrawalId)
  if (!w || w.fundId !== input.fundId) throw new Error('Penarikan dana tidak ditemukan')
  if (w.status === 'SELESAI') {
    throw new Error('Penarikan dana ini sudah ditandai selesai diserahkan ke panitia')
  }
  if (w.status !== 'DICAIRKAN') {
    throw new Error('Dana harus dicairkan oleh Keuangan terlebih dahulu sebelum diserahkan ke panitia')
  }
  w.status = 'SELESAI'
  w.completedByUserId = input.completedByUserId
  w.completedAt = new Date().toISOString()
  return w
}

export function rejectCollectiveWithdrawal(
  store: InMemoryPondokStore,
  input: {
    fundId: string
    withdrawalId: string
    rejectedByUserId: string
    reason: string
  },
): CollectiveWithdrawalRecord {
  const w = store.collectiveWithdrawals.get(input.withdrawalId)
  if (!w || w.fundId !== input.fundId) throw new Error('Pengajuan penarikan tidak ditemukan')
  if (w.status !== 'MENUNGGU_KEUANGAN') {
    throw new Error(`Pengajuan penarikan sudah berstatus ${w.status}`)
  }
  w.status = 'DITOLAK'
  w.approvedByUserId = input.rejectedByUserId
  w.rejectionReason = input.reason.trim()
  return w
}

export function disburseCollectiveAdvance(
  store: InMemoryPondokStore,
  input: {
    fundId: string
    channel: 'KAS_PONDOK' | 'REKENING_BANK'
    amountRupiah: bigint
    note: string
    actorUserId: string
  },
) {
  const fund = store.collectiveFunds.get(input.fundId)
  if (!fund) throw new Error('Dompet kolektif tidak ditemukan')

  const colAcc = store.ledgerAccounts.get(fund.collectiveAccountId)
  const advAcc = store.ledgerAccounts.get(fund.advanceAccountId)
  const currentAdv = advAcc?.balanceRupiah ?? 0n
  const currentCol = colAcc?.balanceRupiah ?? 0n
  if (currentAdv + input.amountRupiah > currentCol) {
    throw new Error('Uang muka kegiatan tidak boleh melebihi sisa dana dompet kolektif')
  }

  const sourceAcc = input.channel === 'KAS_PONDOK' ? 'acc_kas_pondok' : 'acc_bank_bsi'
  return postJournal(store, {
    idempotencyKey: `jrn_kol_adv_${fund.id}_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
    referenceType: 'COLLECTIVE_ADVANCE',
    referenceId: fund.id,
    description: `Uang Muka Kegiatan ${fund.name} (${input.channel})`,
    reason: input.note,
    createdByUserId: input.actorUserId,
    entries: [
      { accountId: fund.advanceAccountId, direction: 'DEBIT', amountRupiah: input.amountRupiah },
      { accountId: sourceAcc, direction: 'KREDIT', amountRupiah: input.amountRupiah },
    ],
  })
}

export function settleCollectiveExpense(
  store: InMemoryPondokStore,
  input: {
    fundId: string
    amountRupiah: bigint
    note: string
    actorUserId: string
  },
) {
  const fund = store.collectiveFunds.get(input.fundId)
  if (!fund) throw new Error('Dompet kolektif tidak ditemukan')

  return postJournal(store, {
    idempotencyKey: `jrn_kol_spj_${fund.id}_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
    referenceType: 'COLLECTIVE_SETTLE',
    referenceId: fund.id,
    description: `Pertanggungjawaban Belanja Kegiatan ${fund.name}`,
    reason: input.note,
    createdByUserId: input.actorUserId,
    entries: [
      { accountId: fund.collectiveAccountId, direction: 'DEBIT', amountRupiah: input.amountRupiah },
      { accountId: fund.advanceAccountId, direction: 'KREDIT', amountRupiah: input.amountRupiah },
    ],
  })
}
