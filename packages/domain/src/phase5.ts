import crypto from 'node:crypto'
import type { InMemoryPondokStore, StudentBillRecord } from '@pondok/db'
import {
  formatRupiah,
  getWibDateKey,
  type BillCategory,
  type BillPaymentChannel,
} from '@pondok/shared'
import { postJournal } from './ledger'
import { enqueueWhatsappMessage } from './phase3'
import { getStudentDailySpentWib } from './pos'

export function createStudentBills(
  store: InMemoryPondokStore,
  input: {
    category: BillCategory
    title: string
    periodLabel: string
    amountRupiah: bigint
    dueDate: string
    targetClassId?: string | null
    targetStudentId?: string | null
    createdByUserId: string
  },
): StudentBillRecord[] {
  if (input.amountRupiah <= 0n) {
    throw new Error('Nominal tagihan harus lebih dari Rp 0')
  }

  const targets = Array.from(store.students.values()).filter((s) => {
    if (s.status !== 'AKTIF') return false
    if (input.targetStudentId && s.id !== input.targetStudentId) return false
    if (input.targetClassId && s.classId !== input.targetClassId) return false
    return true
  })

  if (targets.length === 0) {
    throw new Error('Tidak ada santri aktif yang sesuai sasaran tagihan')
  }

  const now = new Date()
  const nowIso = now.toISOString()
  const ym = nowIso.slice(0, 7).replace('-', '')
  const created: StudentBillRecord[] = []

  for (const student of targets) {
    const rec: StudentBillRecord = {
      id: `bill_${crypto.randomUUID()}`,
      billNo: `TAG-${ym}-${crypto.randomInt(100000, 999999)}`,
      studentId: student.id,
      category: input.category,
      title: input.title.trim(),
      periodLabel: input.periodLabel.trim(),
      amountRupiah: input.amountRupiah,
      dueDate: input.dueDate,
      status: 'BELUM_BAYAR',
      paymentChannel: null,
      journalId: null,
      note: null,
      createdByUserId: input.createdByUserId,
      paidByUserId: null,
      createdAt: nowIso,
      paidAt: null,
    }
    store.studentBills.set(rec.id, rec)
    created.push(rec)

    enqueueWhatsappMessage(store, {
      studentId: student.id,
      eventType: 'TAGIHAN_TERBIT',
      messageText: `[${store.policy.pondokName}] Tagihan baru ${rec.title} (${rec.periodLabel}) untuk ananda ${student.fullName} sebesar ${formatRupiah(rec.amountRupiah)}. Jatuh tempo: ${rec.dueDate}. Pembayaran dapat dilakukan di Portal Orang Tua atau Loket Pondok.`,
    })
  }

  return created
}

export function payStudentBill(
  store: InMemoryPondokStore,
  input: {
    billId: string
    channel: BillPaymentChannel
    paidByUserId: string
    note?: string
  },
): { bill: StudentBillRecord; journalId: string } {
  store.ensureSystemAccounts()
  const bill = store.studentBills.get(input.billId)
  if (!bill) throw new Error('Tagihan tidak ditemukan')
  if (bill.status === 'LUNAS') throw new Error('Tagihan ini sudah lunas')
  if (bill.status === 'DIBATALKAN') throw new Error('Tagihan sudah dibatalkan')

  const student = store.students.get(bill.studentId)
  if (!student) throw new Error('Data santri tidak ditemukan')

  let sourceAccountId: string
  if (input.channel === 'DOMPET_SANTRI') {
    const stuAcc = store.ledgerAccounts.get(student.ledgerAccountId)
    if (!stuAcc || stuAcc.balanceRupiah < bill.amountRupiah) {
      throw new Error(
        `Saldo dompet ${student.fullName} (${formatRupiah(stuAcc?.balanceRupiah ?? 0n)}) belum mencukupi tagihan ${formatRupiah(bill.amountRupiah)}. Silakan top-up saldo terlebih dahulu.`,
      )
    }
    sourceAccountId = student.ledgerAccountId
  } else if (input.channel === 'TUNAI_LOKET') {
    sourceAccountId = 'acc_kas_pondok'
  } else {
    sourceAccountId = 'acc_bank_bsi'
  }

  const { journal } = postJournal(store, {
    idempotencyKey: `jrn_bill_${bill.id}`,
    referenceType: 'STUDENT_BILL_PAYMENT',
    referenceId: bill.id,
    description: `Pembayaran ${bill.title} (${bill.periodLabel}) — ${student.fullName}`,
    reason: input.note?.trim() || `Kanal ${input.channel}`,
    createdByUserId: input.paidByUserId,
    approvedByUserId: input.paidByUserId,
    entries: [
      { accountId: sourceAccountId, direction: 'DEBIT', amountRupiah: bill.amountRupiah },
      { accountId: 'acc_tagihan_pondok', direction: 'KREDIT', amountRupiah: bill.amountRupiah },
    ],
  })

  bill.status = 'LUNAS'
  bill.paymentChannel = input.channel
  bill.journalId = journal.id
  bill.note = input.note?.trim() || null
  bill.paidByUserId = input.paidByUserId
  bill.paidAt = new Date().toISOString()

  const stuAccAfter = store.ledgerAccounts.get(student.ledgerAccountId)
  enqueueWhatsappMessage(store, {
    studentId: student.id,
    eventType: 'TAGIHAN_LUNAS',
    messageText: `[${store.policy.pondokName}] Alhamdulillah, tagihan ${bill.title} (${bill.periodLabel}) untuk ananda ${student.fullName} sebesar ${formatRupiah(bill.amountRupiah)} dinyatakan LUNAS (${input.channel}). Sisa saldo dompet: ${formatRupiah(stuAccAfter?.balanceRupiah ?? 0n)}.`,
  })

  return { bill, journalId: journal.id }
}

export function promoteStudentsClass(
  store: InMemoryPondokStore,
  input: {
    fromClassId: string
    toClassId: string
  },
): { movedCount: number; fromClassName: string; toClassName: string } {
  if (input.fromClassId === input.toClassId) {
    throw new Error('Kelas asal dan kelas tujuan harus berbeda')
  }
  const fromClass = store.classes.get(input.fromClassId)
  const toClass = store.classes.get(input.toClassId)
  if (!fromClass) throw new Error('Kelas asal tidak ditemukan')
  if (!toClass) throw new Error('Kelas tujuan tidak ditemukan')

  let movedCount = 0
  for (const s of store.students.values()) {
    if (s.classId === fromClass.id && s.status === 'AKTIF') {
      s.classId = toClass.id
      movedCount += 1
    }
  }

  if (movedCount === 0) {
    throw new Error(`Tidak ada santri berstatus AKTIF di kelas ${fromClass.name}`)
  }

  return { movedCount, fromClassName: fromClass.name, toClassName: toClass.name }
}

export function graduateAndRefundStudent(
  store: InMemoryPondokStore,
  input: {
    studentId: string
    newStatus: 'LULUS' | 'KELUAR' | 'PINDAH'
    refundChannel: 'KAS_PONDOK' | 'REKENING_BANK'
    reason: string
    actorUserId: string
  },
): {
  studentId: string
  studentName: string
  newStatus: 'LULUS' | 'KELUAR' | 'PINDAH'
  refundedRupiah: bigint
  journalId: string | null
} {
  const student = store.students.get(input.studentId)
  if (!student) throw new Error('Santri tidak ditemukan')
  if (student.status !== 'AKTIF') {
    throw new Error(`Santri ${student.fullName} sudah berstatus ${student.status}`)
  }

  const acc = store.ledgerAccounts.get(student.ledgerAccountId)
  const balance = acc?.balanceRupiah ?? 0n
  let journalId: string | null = null

  if (balance > 0n) {
    const channelAccountId = input.refundChannel === 'KAS_PONDOK' ? 'acc_kas_pondok' : 'acc_bank_bsi'
    const channelAcc = store.ledgerAccounts.get(channelAccountId)
    if (!channelAcc || channelAcc.balanceRupiah < balance) {
      throw new Error(
        `Saldo ${input.refundChannel === 'KAS_PONDOK' ? 'Kas Tunai Loket' : 'Rekening Bank'} (${formatRupiah(channelAcc?.balanceRupiah ?? 0n)}) belum mencukupi untuk mengembalikan sisa saldo santri sebesar ${formatRupiah(balance)}.`,
      )
    }

    const { journal } = postJournal(store, {
      idempotencyKey: `jrn_refund_${student.id}_${Date.now()}`,
      referenceType: 'REFUND_ALUMNI',
      referenceId: student.id,
      description: `Pengembalian sisa saldo ${student.fullName} (${input.newStatus})`,
      reason: input.reason.trim(),
      createdByUserId: input.actorUserId,
      approvedByUserId: input.actorUserId,
      entries: [
        { accountId: student.ledgerAccountId, direction: 'DEBIT', amountRupiah: balance },
        { accountId: channelAccountId, direction: 'KREDIT', amountRupiah: balance },
      ],
    })
    journalId = journal.id
  }

  student.status = input.newStatus

  const pinRec = store.studentPins.get(student.id)
  if (pinRec) pinRec.isLocked = true
  for (const bio of store.studentBiometrics.values()) {
    if (bio.studentId === student.id && bio.status === 'AKTIF') {
      bio.isLocked = true
    }
  }

  enqueueWhatsappMessage(store, {
    studentId: student.id,
    eventType: 'ALUMNI_REFUND',
    messageText: `[${store.policy.pondokName}] Status ananda ${student.fullName} diperbarui menjadi ${input.newStatus}. Sisa saldo sebesar ${formatRupiah(balance)} ${balance > 0n ? `telah dicairkan melalui ${input.refundChannel === 'KAS_PONDOK' ? 'Kas Loket' : 'Transfer Bank'}` : 'nihil (Rp 0)'}.`,
  })

  return {
    studentId: student.id,
    studentName: student.fullName,
    newStatus: input.newStatus,
    refundedRupiah: balance,
    journalId,
  }
}

export function queueDailyWaRecapBatch(
  store: InMemoryPondokStore,
  now: Date = new Date(),
): { todayWib: string; queuedCount: number } {
  const todayWib = getWibDateKey(now)
  const eventTag = `REKAP_HARIAN_${todayWib}`
  let queuedCount = 0

  for (const stu of store.students.values()) {
    if (stu.status !== 'AKTIF') continue
    const spentToday = getStudentDailySpentWib(store, stu.id, now)
    if (spentToday <= 0n) continue

    const alreadyQueued = store.whatsappOutbox.some(
      (o) => o.studentId === stu.id && o.eventType === eventTag,
    )
    if (alreadyQueued) continue

    const acc = store.ledgerAccounts.get(stu.ledgerAccountId)
    const balance = acc?.balanceRupiah ?? 0n
    const rec = enqueueWhatsappMessage(store, {
      studentId: stu.id,
      eventType: eventTag,
      messageText: `[${store.policy.pondokName}] Rekap Harian (${todayWib}): Total belanja ananda ${stu.fullName} hari ini ${formatRupiah(spentToday)}. Sisa saldo dompet: ${formatRupiah(balance)}.`,
    })
    if (rec) queuedCount += 1
  }

  store.workerState.lastDailyRecapWibDate = todayWib
  return { todayWib, queuedCount }
}
