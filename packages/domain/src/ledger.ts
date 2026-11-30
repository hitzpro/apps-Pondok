import crypto from 'node:crypto'
import type {
  InMemoryPondokStore,
  LedgerAccountRecord,
  LedgerEntryRecord,
  LedgerJournalRecord,
} from '@pondok/db'
import type { JournalDirection, LedgerAccountType } from '@pondok/shared'

export interface JournalEntryInput {
  accountId: string
  direction: JournalDirection
  amountRupiah: bigint
}

export interface PostJournalInput {
  idempotencyKey: string
  referenceType: string
  referenceId: string
  description: string
  reason?: string | null
  createdByUserId: string
  approvedByUserId?: string | null
  reversalOfJournalId?: string | null
  entries: JournalEntryInput[]
}

export interface GoldenRuleSummary {
  totalDompetSantri: bigint
  totalDompetKolektif: bigint
  totalHakUmkm: bigint
  totalLiabilities: bigint
  totalKasPondok: bigint
  totalRekeningBank: bigint
  totalUangMuka: bigint
  totalAssets: bigint
  discrepancy: bigint
  isBalanced: boolean
}

const DEBIT_NORMAL_TYPES: ReadonlySet<LedgerAccountType> = new Set([
  'KAS_PONDOK',
  'REKENING_BANK',
  'UANG_MUKA_KEGIATAN',
  'PENGELUARAN_KEGIATAN',
])

export function isDebitNormalAccount(type: LedgerAccountType): boolean {
  return DEBIT_NORMAL_TYPES.has(type)
}

export function computeBalanceDelta(
  type: LedgerAccountType,
  direction: JournalDirection,
  amount: bigint,
): bigint {
  const debitNormal = isDebitNormalAccount(type)
  if (debitNormal) {
    return direction === 'DEBIT' ? amount : -amount
  }
  return direction === 'KREDIT' ? amount : -amount
}

export function postJournal(
  store: InMemoryPondokStore,
  input: PostJournalInput,
): { journal: LedgerJournalRecord; entries: LedgerEntryRecord[]; deduplicated: boolean } {
  const existing = store.journalByIdempotency.get(input.idempotencyKey)
  if (existing) {
    const existingEntries = store.ledgerEntries.filter((e) => e.journalId === existing.id)
    return { journal: existing, entries: existingEntries, deduplicated: true }
  }

  if (input.entries.length < 2) {
    throw new Error('Jurnal double-entry minimal memiliki 2 entri')
  }

  let totalDebit = 0n
  let totalCredit = 0n
  const pendingBalances = new Map<string, bigint>()

  for (const entry of input.entries) {
    if (entry.amountRupiah <= 0n) {
      throw new Error('Nominal entri jurnal harus lebih besar dari 0')
    }
    const account = store.ledgerAccounts.get(entry.accountId)
    if (!account) {
      throw new Error(`Akun ledger tidak ditemukan: ${entry.accountId}`)
    }
    if (entry.direction === 'DEBIT') {
      totalDebit += entry.amountRupiah
    } else {
      totalCredit += entry.amountRupiah
    }

    const currentBalance = pendingBalances.get(account.id) ?? account.balanceRupiah
    const nextBalance =
      currentBalance + computeBalanceDelta(account.type, entry.direction, entry.amountRupiah)
    if (nextBalance < 0n) {
      throw new Error(`Saldo akun ${account.label} tidak mencukupi (tidak boleh minus)`)
    }
    pendingBalances.set(account.id, nextBalance)
  }

  if (totalDebit !== totalCredit) {
    throw new Error(`Jurnal tidak seimbang: DEBIT ${totalDebit} != KREDIT ${totalCredit}`)
  }

  const now = new Date().toISOString()
  const journal: LedgerJournalRecord = Object.freeze({
    id: `jrn_${crypto.randomUUID()}`,
    idempotencyKey: input.idempotencyKey,
    referenceType: input.referenceType,
    referenceId: input.referenceId,
    description: input.description,
    reason: input.reason ?? null,
    createdByUserId: input.createdByUserId,
    approvedByUserId: input.approvedByUserId ?? null,
    reversalOfJournalId: input.reversalOfJournalId ?? null,
    createdAt: now,
  })

  const createdEntries: LedgerEntryRecord[] = input.entries.map((entry) =>
    Object.freeze({
      id: `ent_${crypto.randomUUID()}`,
      journalId: journal.id,
      accountId: entry.accountId,
      direction: entry.direction,
      amountRupiah: entry.amountRupiah,
      createdAt: now,
    }),
  )

  for (const [accountId, nextBalance] of pendingBalances.entries()) {
    const account = store.ledgerAccounts.get(accountId) as LedgerAccountRecord
    account.balanceRupiah = nextBalance
  }

  store.ledgerJournals.push(journal)
  store.journalByIdempotency.set(journal.idempotencyKey, journal)
  store.ledgerEntries.push(...createdEntries)

  return { journal, entries: createdEntries, deduplicated: false }
}

export function postReversalJournal(
  store: InMemoryPondokStore,
  params: {
    originalJournalId: string
    reason: string
    requestedByUserId: string
    approvedByUserId: string
    idempotencyKey: string
  },
): { journal: LedgerJournalRecord; entries: LedgerEntryRecord[]; deduplicated: boolean } {
  if (!params.reason.trim()) {
    throw new Error('Alasan wajib diisi untuk jurnal pembalik')
  }
  if (params.requestedByUserId === params.approvedByUserId) {
    throw new Error('Jurnal pembalik wajib disetujui oleh dua orang berbeda')
  }

  const original = store.ledgerJournals.find((j) => j.id === params.originalJournalId)
  if (!original) {
    throw new Error('Jurnal asli tidak ditemukan')
  }

  const alreadyReversed = store.ledgerJournals.find(
    (j) => j.reversalOfJournalId === original.id,
  )
  if (alreadyReversed) {
    throw new Error('Jurnal ini sudah pernah dibalik sebelumnya')
  }

  const originalEntries = store.ledgerEntries.filter((e) => e.journalId === original.id)
  const reversedEntries: JournalEntryInput[] = originalEntries.map((entry) => ({
    accountId: entry.accountId,
    direction: entry.direction === 'DEBIT' ? 'KREDIT' : 'DEBIT',
    amountRupiah: entry.amountRupiah,
  }))

  return postJournal(store, {
    idempotencyKey: params.idempotencyKey,
    referenceType: 'REVERSAL',
    referenceId: original.id,
    description: `Pembalikan jurnal ${original.id}: ${original.description}`,
    reason: params.reason.trim(),
    createdByUserId: params.requestedByUserId,
    approvedByUserId: params.approvedByUserId,
    reversalOfJournalId: original.id,
    entries: reversedEntries,
  })
}

export function getGoldenRuleSummary(store: InMemoryPondokStore): GoldenRuleSummary {
  let totalDompetSantri = 0n
  let totalDompetKolektif = 0n
  let totalHakUmkm = 0n
  let totalKasPondok = 0n
  let totalRekeningBank = 0n
  let totalUangMuka = 0n

  for (const acc of store.ledgerAccounts.values()) {
    switch (acc.type) {
      case 'DOMPET_SANTRI':
        totalDompetSantri += acc.balanceRupiah
        break
      case 'DOMPET_KOLEKTIF':
        totalDompetKolektif += acc.balanceRupiah
        break
      case 'HAK_UMKM':
        totalHakUmkm += acc.balanceRupiah
        break
      case 'KAS_PONDOK':
        totalKasPondok += acc.balanceRupiah
        break
      case 'REKENING_BANK':
        totalRekeningBank += acc.balanceRupiah
        break
      case 'UANG_MUKA_KEGIATAN':
        totalUangMuka += acc.balanceRupiah
        break
      case 'PENGELUARAN_KEGIATAN':
        break
    }
  }

  const totalLiabilities = totalDompetSantri + totalDompetKolektif + totalHakUmkm
  const totalAssets = totalKasPondok + totalRekeningBank + totalUangMuka
  const discrepancy = totalAssets - totalLiabilities

  return {
    totalDompetSantri,
    totalDompetKolektif,
    totalHakUmkm,
    totalLiabilities,
    totalKasPondok,
    totalRekeningBank,
    totalUangMuka,
    totalAssets,
    discrepancy,
    isBalanced: discrepancy === 0n,
  }
}

export interface CsvStudentRow {
  line: number
  nis: string
  fullName: string
  className: string
  level: string
  gender: 'PUTRA' | 'PUTRI'
  absenNo: number
  guardianName: string
  guardianWhatsapp: string
  photoUrl: string
}

function splitCsvLine(line: string, delimiter: ',' | ';'): string[] {
  const result: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"'
        i += 1
      } else {
        inQuotes = !inQuotes
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  result.push(current.trim())
  return result
}

function isSafeImportedPhotoUrl(raw: string | undefined): boolean {
  if (!raw) return false
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 500 || /[\s<>"'`]/.test(trimmed)) return false
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('/foto-placeholder/') ||
    trimmed.startsWith('/foto/')
  )
}

export function parseMasterCsv(csvText: string): {
  rows: CsvStudentRow[]
  errors: Array<{ line: number; message: string }>
} {
  const cleanText = csvText.replace(/^\uFEFF/, '')
  const lines = cleanText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)

  const rows: CsvStudentRow[] = []
  const errors: Array<{ line: number; message: string }> = []
  if (lines.length === 0) return { rows, errors: [{ line: 1, message: 'CSV kosong' }] }

  const firstLine = lines[0]!
  const delimiter: ',' | ';' =
    firstLine.includes(';') && !firstLine.includes(',') ? ';' : ','

  const headerParts = splitCsvLine(firstLine, delimiter).map((h) => h.toLowerCase())
  const hasHeader = headerParts.includes('nis') || headerParts.includes('nama')
  const startIdx = hasHeader ? 1 : 0

  for (let i = startIdx; i < lines.length; i++) {
    const lineNo = i + 1
    const cols = splitCsvLine(lines[i]!, delimiter)
    if (cols.length < 8) {
      errors.push({
        line: lineNo,
        message: 'Kolom kurang. Format: nis,nama,kelas,jenjang,gender,absen,nama_wali,wa_wali[,foto_url]',
      })
      continue
    }
    const [nis, fullName, className, level, genderRaw, absenRaw, guardianName, guardianWa, photoUrl] =
      cols
    const gender = genderRaw?.toUpperCase()
    const absenNo = Number(absenRaw)

    if (!nis || !fullName || !className || !level) {
      errors.push({ line: lineNo, message: 'NIS, nama, kelas, dan jenjang wajib diisi' })
      continue
    }
    if (gender !== 'PUTRA' && gender !== 'PUTRI') {
      errors.push({ line: lineNo, message: `Gender harus PUTRA atau PUTRI (ditemukan: ${genderRaw})` })
      continue
    }
    if (!Number.isInteger(absenNo) || absenNo < 1) {
      errors.push({ line: lineNo, message: `Nomor absen tidak valid: ${absenRaw}` })
      continue
    }
    if (!guardianName || !guardianWa || !/^(\+?62|0)8[1-9][0-9]{6,11}$/.test(guardianWa)) {
      errors.push({ line: lineNo, message: `Nomor WhatsApp wali tidak valid: ${guardianWa}` })
      continue
    }

    rows.push({
      line: lineNo,
      nis,
      fullName,
      className,
      level,
      gender,
      absenNo,
      guardianName,
      guardianWhatsapp: guardianWa,
      photoUrl: isSafeImportedPhotoUrl(photoUrl) ? photoUrl!.trim() : `/foto-placeholder/${nis}`,
    })
  }

  return { rows, errors }
}

export interface CsvBankMutationRow {
  line: number
  mutationRef: string
  amountRupiah: bigint
  description: string
}

export function parseBankMutationCsv(csvText: string): {
  rows: CsvBankMutationRow[]
  errors: Array<{ line: number; message: string }>
} {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)

  const rows: CsvBankMutationRow[] = []
  const errors: Array<{ line: number; message: string }> = []
  if (lines.length === 0) return { rows, errors: [{ line: 1, message: 'CSV mutasi kosong' }] }

  const headerLower = lines[0]!.toLowerCase()
  const startIdx = headerLower.includes('ref') || headerLower.includes('nominal') ? 1 : 0

  for (let i = startIdx; i < lines.length; i++) {
    const lineNo = i + 1
    const cols = lines[i]!.split(',').map((c) => c.trim())
    if (cols.length < 2) {
      errors.push({ line: lineNo, message: 'Format minimal: ref_mutasi,nominal[,keterangan]' })
      continue
    }
    const [mutationRef, amountRaw, description] = cols
    const amountNum = Number(amountRaw)
    if (!mutationRef) {
      errors.push({ line: lineNo, message: 'Referensi mutasi wajib diisi' })
      continue
    }
    if (!Number.isInteger(amountNum) || amountNum <= 0) {
      errors.push({ line: lineNo, message: `Nominal harus bilangan bulat positif: ${amountRaw}` })
      continue
    }
    rows.push({
      line: lineNo,
      mutationRef,
      amountRupiah: BigInt(amountNum),
      description: description || 'Mutasi masuk bank',
    })
  }

  return { rows, errors }
}
