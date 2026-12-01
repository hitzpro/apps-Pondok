import { beforeEach, describe, expect, it } from 'vitest'
import { memoryStore } from '@pondok/db'
import { generateTotpCode, getGoldenRuleSummary } from '@pondok/domain'
import { buildApp } from '../app'
import { runBackgroundMaintenanceTick } from '../worker'

function extractCookieValue(setCookieHeaders: string | string[] | undefined, name: string): string | null {
  const list = Array.isArray(setCookieHeaders)
    ? setCookieHeaders
    : setCookieHeaders
      ? [setCookieHeaders]
      : []
  for (const header of list) {
    const firstPart = header.split(';')[0]?.trim()
    if (firstPart?.startsWith(`${name}=`)) {
      return firstPart.slice(name.length + 1)
    }
  }
  return null
}

async function setupAdminAndSeed() {
  const app = await buildApp({ logger: false })
  await app.ready()

  const bootRes = await app.inject({
    method: 'POST',
    url: '/api/auth/bootstrap',
    headers: { 'x-requested-with': 'XMLHttpRequest' },
    payload: {
      username: 'admin_f5',
      fullName: 'Admin Fase Lima',
      password: 'PasswordKuat123!',
    },
  })
  expect(bootRes.statusCode).toBe(200)
  const adminSid = extractCookieValue(bootRes.headers['set-cookie'], 'pondok_sid')!
  const bootJson = bootRes.json() as {
    totpPending: boolean
    totpSetup: { secret: string } | null
  }
  if (bootJson.totpPending && bootJson.totpSetup) {
    const totpRes = await app.inject({
      method: 'POST',
      url: '/api/auth/totp/enable',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: { code: generateTotpCode(bootJson.totpSetup.secret) },
    })
    expect(totpRes.statusCode).toBe(200)
  }

  const seedRes = await app.inject({
    method: 'POST',
    url: '/api/master/seed-pilot',
    headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
  })
  expect(seedRes.statusCode).toBe(200)

  const loginWaliRes = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { 'x-requested-with': 'XMLHttpRequest' },
    payload: {
      username: 'wali.hendra',
      password: 'PilotPondok2026!',
    },
  })
  expect(loginWaliRes.statusCode).toBe(200)
  const waliSid = extractCookieValue(loginWaliRes.headers['set-cookie'], 'pondok_sid')!

  return { app, adminSid, waliSid }
}

describe('Fase 5 — Kebijakan Dinamis, Tagihan Rutin, Kenaikan Kelas/Alumni, Worker & Backup', () => {
  beforeEach(() => {
    memoryStore.reset()
  })

  it('Kebijakan Dinamis: batas jajan wali mengikuti guardianMaxDailyLimitRupiah & voucher tunai UMKM memakai cashSettlementExpiryMinutes', async () => {
    const { app, adminSid, waliSid } = await setupAdminAndSeed()

    // 1. Update kebijakan pondok (batas maksimal wali 100rb, voucher tunai 15 menit)
    const patchPolicy = await app.inject({
      method: 'PATCH',
      url: '/api/ops/policy',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        pondokName: 'Pesantren Al-Ikhlas Nusantara',
        pondokAddress: 'Jl. Raya Pesantren No. 99, Kab. Bogor',
        defaultDailyLimitRupiah: 25000,
        guardianMaxDailyLimitRupiah: 100000,
        topupMakerCheckerThresholdRupiah: 750000,
        largeTransactionThresholdRupiah: 50000,
        cashSettlementExpiryMinutes: 15,
        autoDailyWaRecapEnabled: true,
        dailyWaRecapHourWib: 18,
      },
    })
    expect(patchPolicy.statusCode).toBe(200)
    expect(memoryStore.policy.pondokName).toBe('Pesantren Al-Ikhlas Nusantara')
    expect(memoryStore.policy.cashSettlementExpiryMinutes).toBe(15)

    // 2. Uji cap dinamis batas jajan wali (90rb lolos, 120rb ditolak)
    const ahmad = Array.from(memoryStore.students.values()).find((s) => s.nis === '2026001')!
    const okLimit = await app.inject({
      method: 'PATCH',
      url: `/api/guardian/students/${ahmad.id}/daily-limit`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${waliSid}` },
      payload: { dailyLimitRupiah: 90000 },
    })
    expect(okLimit.statusCode).toBe(200)
    expect(okLimit.json().dailyLimitRupiah).toBe(90000)

    const overLimit = await app.inject({
      method: 'PATCH',
      url: `/api/guardian/students/${ahmad.id}/daily-limit`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${waliSid}` },
      payload: { dailyLimitRupiah: 120000 },
    })
    expect(overLimit.statusCode).toBe(400)

    // 3. Uji voucher tunai UMKM memakai expiry 15 menit & disapu otomatis oleh background worker
    // Buat staf kedua untuk maker-checker persetujuan settlement
    await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        username: 'staf_f5_kasir',
        fullName: 'Staf Keuangan F5',
        role: 'STAF_KEUANGAN',
        password: 'PasswordStaf123!',
        assignedClassIds: ['cls_7a_putra'],
      },
    })
    const stafLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-requested-with': 'XMLHttpRequest' },
      payload: { username: 'staf_f5_kasir', password: 'PasswordStaf123!' },
    })
    const stafSid = extractCookieValue(stafLogin.headers['set-cookie'], 'pondok_sid')!

    // Isi saldo Ahmad (tunai loket agar acc_kas_pondok punya kas fisik) & saldo UMKM via POS Rp 20.000
    await app.inject({
      method: 'POST',
      url: '/api/topups',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        studentId: ahmad.id,
        type: 'TUNAI',
        amountRupiah: 50000,
        idempotencyKey: 'topup_tunai_f5_1',
      },
    })
    const pinRes = await app.inject({
      method: 'POST',
      url: '/api/pins/issue',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: { studentId: ahmad.id },
    })
    const pin = (pinRes.json() as { oneTimePlaintextPin: string }).oneTimePlaintextPin
    const umkm = Array.from(memoryStore.umkmMerchants.values())[0]!

    const stateRes = await app.inject({
      method: 'GET',
      url: `/api/pos/terminal/cashier-state?umkmId=${encodeURIComponent(umkm.id)}`,
      headers: { cookie: `pondok_sid=${adminSid}` },
    })
    const pairingPin = (stateRes.json() as { terminal: { pairingPin: string } }).terminal.pairingPin
    const pairRes = await app.inject({
      method: 'POST',
      url: '/api/pos/terminal/pair',
      headers: { 'x-requested-with': 'XMLHttpRequest' },
      payload: { pairingPin },
    })
    const displaySid = extractCookieValue(pairRes.headers['set-cookie'], 'pondok_display_sid')!
    await app.inject({
      method: 'POST',
      url: '/api/pos/terminal/lock-order',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: { umkmId: umkm.id, studentId: ahmad.id, amountRupiah: 20000 },
    })
    const payPos = await app.inject({
      method: 'POST',
      url: '/api/pos/terminal/submit-pin',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_display_sid=${displaySid}` },
      payload: { pin },
    })
    expect(payPos.statusCode).toBe(200)

    const reqSettle = await app.inject({
      method: 'POST',
      url: '/api/settlements',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${stafSid}` },
      payload: {
        umkmId: umkm.id,
        amountRupiah: 20000,
        channel: 'KAS_PONDOK',
        pickupSchedule: 'AMBIL_SEKARANG_30_MENIT',
        note: 'Ambil tunai sore',
      },
    })
    expect(reqSettle.statusCode).toBe(200)
    const settleId = (reqSettle.json() as { settlement: { id: string } }).settlement.id

    const appSettle = await app.inject({
      method: 'POST',
      url: `/api/settlements/${settleId}/approve`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {},
    })
    expect(appSettle.statusCode).toBe(200)
    const approved = appSettle.json().settlement as { status: string; expiresAt: string }
    expect(approved.status).toBe('SIAP_DIAMBIL')

    // Jalankan worker seolah waktu sudah lewat 20 menit (> 15 menit kebijakan dinamis)
    const future = new Date(Date.now() + 20 * 60 * 1000)
    const tick = await runBackgroundMaintenanceTick({ now: future })
    expect(tick.sweptSettlementCount).toBe(1)
    expect(memoryStore.umkmSettlements.get(settleId)?.status).toBe('KADALUWARSA')
    expect(getGoldenRuleSummary(memoryStore).discrepancy).toBe(0n)

    await app.close()
  })

  it('Tagihan Rutin Pondok: terbit massal, bayar via Portal Wali, bayar tunai loket, dan batal menjaga Golden Rule tetap 0', async () => {
    const { app, adminSid, waliSid } = await setupAdminAndSeed()

    const ahmad = Array.from(memoryStore.students.values()).find((s) => s.nis === '2026001')!
    const bilal = Array.from(memoryStore.students.values()).find((s) => s.nis === '2026002')!
    const dzakir = Array.from(memoryStore.students.values()).find((s) => s.nis === '2026003')!

    // Isi saldo Ahmad Rp 200.000
    await app.inject({
      method: 'POST',
      url: '/api/topups/simulate-va',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        vaNumber: ahmad.vaNumber,
        amountRupiah: 200000,
        bankCode: 'BSI',
        outcome: 'SETTLEMENT',
      },
    })

    // Terbitkan tagihan SPP massal untuk kelas 7A Putra
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/ops/bills',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        category: 'SPP',
        title: 'SPP Bulanan',
        periodLabel: '2026-12',
        amountRupiah: 120000,
        dueDate: '2026-12-10',
        targetClassId: 'cls_7a_putra',
      },
    })
    expect(createRes.statusCode).toBe(200)
    const bills = createRes.json().bills as Array<{ id: string; studentId: string; status: string }>
    expect(bills.length).toBeGreaterThanOrEqual(3)

    const ahmadBill = bills.find((b) => b.studentId === ahmad.id)!
    const bilalBill = bills.find((b) => b.studentId === bilal.id)!
    const dzakirBill = bills.find((b) => b.studentId === dzakir.id)!

    // Wali Hendra membayar tagihan Ahmad dari dompet santri
    const waliPayOk = await app.inject({
      method: 'POST',
      url: `/api/guardian/bills/${ahmadBill.id}/pay`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${waliSid}` },
      payload: {},
    })
    expect(waliPayOk.statusCode).toBe(200)
    expect(waliPayOk.json().bill.status).toBe('LUNAS')

    // Wali Hendra tidak boleh membayar tagihan Bilal (anak wali lain)
    const waliPayForbidden = await app.inject({
      method: 'POST',
      url: `/api/guardian/bills/${bilalBill.id}/pay`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${waliSid}` },
      payload: {},
    })
    expect(waliPayForbidden.statusCode).toBe(403)

    // Admin melunasi tagihan Bilal via tunai loket
    const loketPayOk = await app.inject({
      method: 'POST',
      url: `/api/ops/bills/${bilalBill.id}/pay`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: { channel: 'TUNAI_LOKET', note: 'Dibayar tunai oleh wali di loket' },
    })
    expect(loketPayOk.statusCode).toBe(200)
    expect(loketPayOk.json().bill.status).toBe('LUNAS')

    // Batalkan tagihan Dzakir (misal mendapat beasiswa penuh)
    const cancelRes = await app.inject({
      method: 'POST',
      url: `/api/ops/bills/${dzakirBill.id}/cancel`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {},
    })
    expect(cancelRes.statusCode).toBe(200)
    expect(cancelRes.json().bill.status).toBe('DIBATALKAN')

    // Pastikan saldo acc_tagihan_pondok = 240.000 & Golden Rule discrepancy = 0
    expect(memoryStore.ledgerAccounts.get('acc_tagihan_pondok')?.balanceRupiah).toBe(240000n)
    const gr = getGoldenRuleSummary(memoryStore)
    expect(gr.isBalanced).toBe(true)
    expect(gr.discrepancy).toBe(0n)

    await app.close()
  })

  it('Kenaikan Kelas Massal, Kelulusan + Pengembalian Saldo Alumni, Backup & Snapshot Round-Trip', async () => {
    const { app, adminSid } = await setupAdminAndSeed()

    const ay = Array.from(memoryStore.academicYears.values())[0]!
    // Buat kelas tujuan 8A Putra
    const createClsRes = await app.inject({
      method: 'POST',
      url: '/api/master/classes',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        academicYearId: ay.id,
        name: '8A Putra (Pilot)',
        level: '8',
        gender: 'PUTRA',
      },
    })
    expect(createClsRes.statusCode).toBe(200)
    const cls8aId = (createClsRes.json() as { class: { id: string } }).class.id

    // Kenaikan kelas massal 7A Putra -> 8A Putra
    const promoteRes = await app.inject({
      method: 'POST',
      url: '/api/ops/promote-class',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        fromClassId: 'cls_7a_putra',
        toClassId: cls8aId,
        note: 'Kenaikan kelas akhir tahun ajaran',
      },
    })
    expect(promoteRes.statusCode).toBe(200)
    expect(promoteRes.json().movedCount).toBeGreaterThanOrEqual(5)

    // Pilih Ahmad Zaki (cek sudah di 8A), pastikan saldonya positif lalu luluskan + refund tunai
    const ahmad = Array.from(memoryStore.students.values()).find((s) => s.nis === '2026001')!
    expect(ahmad.classId).toBe(cls8aId)

    await app.inject({
      method: 'POST',
      url: '/api/topups/simulate-va',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        vaNumber: ahmad.vaNumber,
        amountRupiah: 75000,
        bankCode: 'BSI',
        outcome: 'SETTLEMENT',
      },
    })
    const balBeforeGrad = Number(memoryStore.ledgerAccounts.get(ahmad.ledgerAccountId)?.balanceRupiah ?? 0n)
    expect(balBeforeGrad).toBeGreaterThan(0)

    const gradRes = await app.inject({
      method: 'POST',
      url: '/api/ops/graduate-student',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        studentId: ahmad.id,
        newStatus: 'LULUS',
        refundChannel: 'REKENING_BANK',
        reason: 'Lulus kelas akhir dan pengembalian sisa uang saku ke wali',
      },
    })
    expect(gradRes.statusCode).toBe(200)
    expect(gradRes.json().newStatus).toBe('LULUS')
    expect(gradRes.json().refundedRupiah).toBe(balBeforeGrad)
    expect(memoryStore.students.get(ahmad.id)?.status).toBe('LULUS')
    expect(memoryStore.ledgerAccounts.get(ahmad.ledgerAccountId)?.balanceRupiah).toBe(0n)
    expect(getGoldenRuleSummary(memoryStore).discrepancy).toBe(0n)

    // Terbitkan 1 tagihan untuk uji snapshot round-trip beserta worker trigger
    await app.inject({
      method: 'POST',
      url: '/api/ops/bills',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        category: 'UANG_MAKAN',
        title: 'Uang Makan Desember',
        periodLabel: '2026-12',
        amountRupiah: 300000,
        dueDate: '2026-12-15',
        targetClassId: cls8aId,
      },
    })

    const workerRun1 = await app.inject({
      method: 'POST',
      url: '/api/ops/worker/run-now',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: { forceDailyRecap: true },
    })
    expect(workerRun1.statusCode).toBe(200)

    const backupRes = await app.inject({
      method: 'GET',
      url: '/api/ops/backup-snapshot',
      headers: { cookie: `pondok_sid=${adminSid}` },
    })
    expect(backupRes.statusCode).toBe(200)
    expect(backupRes.headers['content-disposition']).toContain('pondok-trx-backup-')

    const backupBody = backupRes.json() as { snapshot: Record<string, unknown> }
    const billCountBefore = memoryStore.studentBills.size
    expect(billCountBefore).toBeGreaterThan(0)

    // Simulasi restart + hidrasi snapshot Fase 5
    const serialized = JSON.stringify(backupBody.snapshot)
    memoryStore.reset()
    expect(memoryStore.studentBills.size).toBe(0)

    memoryStore.hydrateSnapshot(JSON.parse(serialized) as Record<string, unknown>)
    expect(memoryStore.studentBills.size).toBe(billCountBefore)
    expect(memoryStore.ledgerAccounts.has('acc_tagihan_pondok')).toBe(true)
    expect(typeof memoryStore.policy.guardianMaxDailyLimitRupiah).toBe('bigint')
    expect(typeof memoryStore.policy.cashSettlementExpiryMinutes).toBe('number')

    await app.close()
  })
})
