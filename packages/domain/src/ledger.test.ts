import { describe, expect, it, beforeEach } from 'vitest'
import { InMemoryPondokStore } from '@pondok/db'
import {
  executeUmkmPurchase,
  generateStrongStudentPin,
  generateTotpCode,
  generateTotpSecret,
  getGoldenRuleSummary,
  hashStudentPin,
  isWeakStudentPin,
  postJournal,
  postReversalJournal,
  processBankVaWebhook,
  signBankWebhookPayload,
  verifyBankWebhookSignature,
  verifyTotpCode,
  voidUmkmPurchase,
} from './index'

describe('Ledger Invariants & Aturan Emas', () => {
  let store: InMemoryPondokStore

  beforeEach(() => {
    store = new InMemoryPondokStore()
    store.ledgerAccounts.set('acc_santri_1', {
      id: 'acc_santri_1',
      type: 'DOMPET_SANTRI',
      ownerId: 'stu_1',
      label: 'Dompet Santri Ahmad',
      balanceRupiah: 0n,
      createdAt: new Date().toISOString(),
    })
    store.ledgerAccounts.set('acc_umkm_1', {
      id: 'acc_umkm_1',
      type: 'HAK_UMKM',
      ownerId: 'umkm_1',
      label: 'Hak Koperasi Pondok',
      balanceRupiah: 0n,
      createdAt: new Date().toISOString(),
    })
  })

  it('menolak jurnal yang tidak seimbang antara debit dan kredit', () => {
    expect(() =>
      postJournal(store, {
        idempotencyKey: 'unbalanced-1',
        referenceType: 'TOPUP',
        referenceId: 'top_1',
        description: 'Uji tidak seimbang',
        createdByUserId: 'usr_1',
        entries: [
          { accountId: 'acc_kas_pondok', direction: 'DEBIT', amountRupiah: 50_000n },
          { accountId: 'acc_santri_1', direction: 'KREDIT', amountRupiah: 40_000n },
        ],
      }),
    ).toThrow(/tidak seimbang/)
    expect(store.ledgerJournals).toHaveLength(0)
  })

  it('menjamin idempotency key tidak menggandakan saldo saat dikirim ulang', () => {
    const first = postJournal(store, {
      idempotencyKey: 'topup-idem-1',
      referenceType: 'TOPUP',
      referenceId: 'top_1',
      description: 'Top-up tunai Rp 100.000',
      createdByUserId: 'usr_1',
      entries: [
        { accountId: 'acc_kas_pondok', direction: 'DEBIT', amountRupiah: 100_000n },
        { accountId: 'acc_santri_1', direction: 'KREDIT', amountRupiah: 100_000n },
      ],
    })
    const second = postJournal(store, {
      idempotencyKey: 'topup-idem-1',
      referenceType: 'TOPUP',
      referenceId: 'top_1',
      description: 'Top-up tunai Rp 100.000',
      createdByUserId: 'usr_1',
      entries: [
        { accountId: 'acc_kas_pondok', direction: 'DEBIT', amountRupiah: 100_000n },
        { accountId: 'acc_santri_1', direction: 'KREDIT', amountRupiah: 100_000n },
      ],
    })

    expect(first.deduplicated).toBe(false)
    expect(second.deduplicated).toBe(true)
    expect(second.journal.id).toBe(first.journal.id)
    expect(store.ledgerAccounts.get('acc_santri_1')?.balanceRupiah).toBe(100_000n)
  })

  it('menolak transaksi yang membuat saldo negatif termasuk ratusan permintaan paralel', async () => {
    postJournal(store, {
      idempotencyKey: 'seed-bal-1',
      referenceType: 'TOPUP',
      referenceId: 'top_seed',
      description: 'Top-up awal Rp 50.000',
      createdByUserId: 'usr_1',
      entries: [
        { accountId: 'acc_kas_pondok', direction: 'DEBIT', amountRupiah: 50_000n },
        { accountId: 'acc_santri_1', direction: 'KREDIT', amountRupiah: 50_000n },
      ],
    })

    const attempts = Array.from({ length: 100 }, (_, i) =>
      Promise.resolve().then(() => {
        try {
          postJournal(store, {
            idempotencyKey: `spend-${i}`,
            referenceType: 'UMKM_TX',
            referenceId: `tx_${i}`,
            description: 'Belanja Rp 10.000',
            createdByUserId: 'usr_umkm',
            entries: [
              { accountId: 'acc_santri_1', direction: 'DEBIT', amountRupiah: 10_000n },
              { accountId: 'acc_umkm_1', direction: 'KREDIT', amountRupiah: 10_000n },
            ],
          })
          return true
        } catch {
          return false
        }
      }),
    )

    const results = await Promise.all(attempts)
    const successes = results.filter(Boolean).length
    expect(successes).toBe(5)
    expect(store.ledgerAccounts.get('acc_santri_1')?.balanceRupiah).toBe(0n)
    expect(store.ledgerAccounts.get('acc_umkm_1')?.balanceRupiah).toBe(50_000n)

    const golden = getGoldenRuleSummary(store)
    expect(golden.isBalanced).toBe(true)
    expect(golden.discrepancy).toBe(0n)
  })

  it('menjaga aturan emas setelah ratusan top-up acak dan jurnal pembalik dua orang', () => {
    const journalIds: string[] = []
    for (let i = 0; i < 200; i++) {
      const amount = BigInt((i + 1) * 1000)
      const isCash = i % 2 === 0
      const sourceAccount = isCash ? 'acc_kas_pondok' : 'acc_bank_bsi'
      const { journal } = postJournal(store, {
        idempotencyKey: `batch-${i}`,
        referenceType: 'TOPUP',
        referenceId: `top_${i}`,
        description: `Top-up #${i}`,
        createdByUserId: 'usr_staf',
        entries: [
          { accountId: sourceAccount, direction: 'DEBIT', amountRupiah: amount },
          { accountId: 'acc_santri_1', direction: 'KREDIT', amountRupiah: amount },
        ],
      })
      journalIds.push(journal.id)
    }

    expect(() =>
      postReversalJournal(store, {
        originalJournalId: journalIds[0]!,
        reason: 'Salah input nominal',
        requestedByUserId: 'usr_staf',
        approvedByUserId: 'usr_staf',
        idempotencyKey: 'rev-same-user',
      }),
    ).toThrow(/dua orang berbeda/)

    postReversalJournal(store, {
      originalJournalId: journalIds[0]!,
      reason: 'Salah input nominal pada loket',
      requestedByUserId: 'usr_staf',
      approvedByUserId: 'usr_admin',
      idempotencyKey: 'rev-valid-1',
    })

    const golden = getGoldenRuleSummary(store)
    expect(golden.isBalanced).toBe(true)
    expect(golden.discrepancy).toBe(0n)
  })

  it('memverifikasi TOTP 6 digit dengan benar', () => {
    const secret = generateTotpSecret()
    const now = 1_700_000_000_000
    const code = generateTotpCode(secret, now)
    expect(verifyTotpCode(secret, code, now)).toBe(true)
    expect(verifyTotpCode(secret, '000000', now)).toBe(false)
  })
})

describe('Fase 2: Simulasi VA Bank Webhook, PIN 4-Digit, dan POS UMKM', () => {
  let store: InMemoryPondokStore

  beforeEach(() => {
    store = new InMemoryPondokStore()
    const now = new Date().toISOString()
    store.ledgerAccounts.set('acc_stu_1', {
      id: 'acc_stu_1',
      type: 'DOMPET_SANTRI',
      ownerId: 'stu_1',
      label: 'Dompet Santri Ahmad',
      balanceRupiah: 0n,
      createdAt: now,
    })
    store.students.set('stu_1', {
      id: 'stu_1',
      nis: '2026001',
      fullName: 'Ahmad Zaki',
      classId: 'cls_7a',
      absenNo: 1,
      photoUrl: '/foto/2026001',
      guardianId: 'wal_1',
      status: 'AKTIF',
      dailyLimitRupiah: 25_000n,
      vaNumber: '881002026001',
      ledgerAccountId: 'acc_stu_1',
      createdAt: now,
    })
    store.ledgerAccounts.set('acc_umk_1', {
      id: 'acc_umk_1',
      type: 'HAK_UMKM',
      ownerId: 'umk_1',
      label: 'Hak Koperasi Pondok',
      balanceRupiah: 0n,
      createdAt: now,
    })
    store.umkmMerchants.set('umk_1', {
      id: 'umk_1',
      name: 'Koperasi Pondok',
      category: 'KOPERASI',
      userId: 'usr_umkm_1',
      settlementRule: 'HARIAN',
      ledgerAccountId: 'acc_umk_1',
      createdAt: now,
    })
  })

  it('memverifikasi signature webhook VA bank, mengkredit saldo otomatis, dan mencegah duplikasi', () => {
    const body = JSON.stringify({ vaNumber: '881002026001', amountRupiah: 150000 })
    const sig = signBankWebhookPayload(body)
    expect(verifyBankWebhookSignature(body, sig)).toBe(true)
    expect(verifyBankWebhookSignature(body, '0'.repeat(64))).toBe(false)

    const first = processBankVaWebhook(store, {
      providerRef: 'BSI-REF-001',
      vaNumber: '881002026001',
      bankCode: 'BSI',
      amountRupiah: 150_000n,
      status: 'SETTLEMENT',
    })
    const duplicate = processBankVaWebhook(store, {
      providerRef: 'BSI-REF-001',
      vaNumber: '881002026001',
      bankCode: 'BSI',
      amountRupiah: 150_000n,
      status: 'SETTLEMENT',
    })

    expect(first.deduplicated).toBe(false)
    expect(duplicate.deduplicated).toBe(true)
    expect(store.ledgerAccounts.get('acc_stu_1')?.balanceRupiah).toBe(150_000n)
    expect(store.ledgerAccounts.get('acc_bank_bsi')?.balanceRupiah).toBe(150_000n)
    expect(getGoldenRuleSummary(store).isBalanced).toBe(true)
  })

  it('menolak pola PIN lemah dan mengunci PIN otomatis setelah 3 kali salah', () => {
    expect(isWeakStudentPin('1234', '2026001')).toBe(true)
    expect(isWeakStudentPin('0000', '2026001')).toBe(true)
    expect(isWeakStudentPin('6001', '2026001')).toBe(true)

    const pin = generateStrongStudentPin('2026001')
    expect(isWeakStudentPin(pin, '2026001')).toBe(false)

    processBankVaWebhook(store, {
      providerRef: 'VA-SEED-1',
      vaNumber: '881002026001',
      bankCode: 'BSI',
      amountRupiah: 100_000n,
      status: 'SETTLEMENT',
    })

    store.studentPins.set('stu_1', {
      studentId: 'stu_1',
      pinHmac: hashStudentPin('stu_1', pin),
      failedAttempts: 0,
      isLocked: false,
      resetCount: 0,
      issuedByUserId: 'usr_staf',
      lastChangedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    })

    const wrongPin = pin === '9047' ? '8391' : '9047'
    for (let i = 1; i <= 3; i++) {
      expect(() =>
        executeUmkmPurchase(store, {
          umkmId: 'umk_1',
          studentId: 'stu_1',
          amountRupiah: 5_000n,
          pin: wrongPin,
          cashierUserId: 'usr_umkm_1',
          idempotencyKey: `wrong-${i}`,
        }),
      ).toThrow()
    }

    expect(store.studentPins.get('stu_1')?.isLocked).toBe(true)
    expect(() =>
      executeUmkmPurchase(store, {
        umkmId: 'umk_1',
        studentId: 'stu_1',
        amountRupiah: 5_000n,
        pin,
        cashierUserId: 'usr_umkm_1',
        idempotencyKey: 'locked-attempt',
      }),
    ).toThrow(/terkunci/)
  })

  it('menegakkan batas jajan harian WIB, transaksi POS atomik, dan void dalam 5 menit', () => {
    const pin = generateStrongStudentPin('2026001')
    store.studentPins.set('stu_1', {
      studentId: 'stu_1',
      pinHmac: hashStudentPin('stu_1', pin),
      failedAttempts: 0,
      isLocked: false,
      resetCount: 0,
      issuedByUserId: 'usr_staf',
      lastChangedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    })

    processBankVaWebhook(store, {
      providerRef: 'VA-POS-1',
      vaNumber: '881002026001',
      bankCode: 'BRI',
      amountRupiah: 100_000n,
      status: 'SETTLEMENT',
    })

    const tx1 = executeUmkmPurchase(store, {
      umkmId: 'umk_1',
      studentId: 'stu_1',
      amountRupiah: 20_000n,
      pin,
      itemNote: 'Makan siang',
      cashierUserId: 'usr_umkm_1',
      idempotencyKey: 'pos-1',
    })
    expect(tx1.remainingBalanceRupiah).toBe(80_000n)
    expect(tx1.remainingDailyLimitRupiah).toBe(5_000n)

    // Melebihi sisa limit harian (20rb + 10rb > 25rb)
    expect(() =>
      executeUmkmPurchase(store, {
        umkmId: 'umk_1',
        studentId: 'stu_1',
        amountRupiah: 10_000n,
        pin,
        cashierUserId: 'usr_umkm_1',
        idempotencyKey: 'pos-2-over',
      }),
    ).toThrow(/batas jajan harian/)

    // Void dalam 5 menit mengembalikan saldo dan jatah limit harian
    const voided = voidUmkmPurchase(store, {
      transactionId: tx1.transaction.id,
      reason: 'Salah ketik harga oleh kasir',
      actorUserId: 'usr_umkm_1',
    })
    expect(voided.status).toBe('DIBATALKAN')
    expect(store.ledgerAccounts.get('acc_stu_1')?.balanceRupiah).toBe(100_000n)
    expect(store.ledgerAccounts.get('acc_umk_1')?.balanceRupiah).toBe(0n)
    expect(getGoldenRuleSummary(store).isBalanced).toBe(true)
  })
})
