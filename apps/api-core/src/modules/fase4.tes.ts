import { beforeEach, describe, expect, it } from 'vitest'
import { memoryStore } from '@pondok/db'
import { generateTotpCode } from '@pondok/domain'
import { buildApp } from '../app'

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
      username: 'admin_f4',
      fullName: 'Admin Fase Empat',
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

describe('Fase 4 — Portal Orang Tua, Rekap WA Harian, Laporan & Snapshot Persistensi', () => {
  beforeEach(() => {
    memoryStore.reset()
  })

  it('Portal Orang Tua: wali.hendra bisa top-up VA, ubah limit, kunci kartu, dan terisolasi dari anak wali lain', async () => {
    const { app, adminSid, waliSid } = await setupAdminAndSeed()

    // 1. Wali Hendra melihat portalnya (hanya Ahmad Zaki)
    const portalRes = await app.inject({
      method: 'GET',
      url: '/api/guardian/portal',
      headers: { cookie: `pondok_sid=${waliSid}` },
    })
    expect(portalRes.statusCode).toBe(200)
    const portalBody = portalRes.json() as {
      guardian: { id: string; fullName: string }
      children: Array<{ id: string; nis: string; fullName: string; balanceRupiah: number; dailyLimitRupiah: number }>
    }
    expect(portalBody.guardian.id).toBe('wal_2026001')
    expect(portalBody.children.length).toBe(1)
    const ahmadId = portalBody.children[0]!.id
    expect(portalBody.children[0]!.nis).toBe('2026001')

    // Cari anak wali lain (Bilal Pratama - wal_2026002) untuk menguji isolasi antar-wali
    const bilal = Array.from(memoryStore.students.values()).find((s) => s.nis === '2026002')!
    expect(bilal.guardianId).not.toBe('wal_2026001')

    const crossLimitRes = await app.inject({
      method: 'PATCH',
      url: `/api/guardian/students/${bilal.id}/daily-limit`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${waliSid}` },
      payload: { dailyLimitRupiah: 20000 },
    })
    expect(crossLimitRes.statusCode).toBe(403)

    const crossTopupRes = await app.inject({
      method: 'POST',
      url: '/api/guardian/topup-transfer',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${waliSid}` },
      payload: {
        studentId: bilal.id,
        amountRupiah: 50000,
        bankCode: 'BSI',
        idempotencyKey: 'cross_test_1',
      },
    })
    expect(crossTopupRes.statusCode).toBe(403)

    // 2. Buat transfer VA + simulasi pembayaran lunas
    const initialBalance = portalBody.children[0]!.balanceRupiah
    const createVaRes = await app.inject({
      method: 'POST',
      url: '/api/guardian/topup-transfer',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${waliSid}` },
      payload: {
        studentId: ahmadId,
        amountRupiah: 50000,
        bankCode: 'BSI',
        note: 'Uang saku pekan ini',
        idempotencyKey: 'va_hendra_1',
      },
    })
    expect(createVaRes.statusCode).toBe(200)
    const vaBody = createVaRes.json() as { topup: { id: string; status: string } }
    expect(vaBody.topup.status).toBe('MENUNGGU')

    const simPaidRes = await app.inject({
      method: 'POST',
      url: `/api/guardian/topup-transfer/${vaBody.topup.id}/simulate-paid`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${waliSid}` },
      payload: {},
    })
    expect(simPaidRes.statusCode).toBe(200)
    const simBody = simPaidRes.json() as { balanceAfterRupiah: number }
    expect(simBody.balanceAfterRupiah).toBe(initialBalance + 50000)

    // 3. Ubah batas jajan harian Ahmad Zaki
    const limitRes = await app.inject({
      method: 'PATCH',
      url: `/api/guardian/students/${ahmadId}/daily-limit`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${waliSid}` },
      payload: { dailyLimitRupiah: 30000 },
    })
    expect(limitRes.statusCode).toBe(200)
    expect(limitRes.json().dailyLimitRupiah).toBe(30000)

    // 4. Daftarkan kartu RFID/biometrik (maker-checker dua orang) lalu kunci & buka kunci dari Portal Wali
    const stafCreate = await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        username: 'staf_f4_bio',
        fullName: 'Staf Biometrik F4',
        role: 'STAF_KEUANGAN',
        password: 'PasswordStaf123!',
        assignedClassIds: ['cls_7a_putra'],
      },
    })
    expect(stafCreate.statusCode).toBe(200)
    const stafLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-requested-with': 'XMLHttpRequest' },
      payload: { username: 'staf_f4_bio', password: 'PasswordStaf123!' },
    })
    const stafSid = extractCookieValue(stafLogin.headers['set-cookie'], 'pondok_sid')!

    const bioReqRes = await app.inject({
      method: 'POST',
      url: '/api/biometrics/enroll-requests',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        studentId: ahmadId,
        method: 'RFID_NFC',
        label: 'Kartu Utama Ahmad',
        credentialId: 'NFC-AHMAD-001',
        tokenSecret: 'NFC-SECRET-AHMAD-001',
        note: 'Aktivasi kartu Ahmad',
      },
    })
    expect(bioReqRes.statusCode).toBe(200)
    const bioReqId = (bioReqRes.json() as { request: { id: string } }).request.id

    const bioConfirmRes = await app.inject({
      method: 'POST',
      url: `/api/biometrics/enroll-requests/${bioReqId}/confirm`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${stafSid}` },
      payload: {},
    })
    expect(bioConfirmRes.statusCode).toBe(200)

    const lockRes = await app.inject({
      method: 'POST',
      url: `/api/guardian/students/${ahmadId}/toggle-biometric-lock`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${waliSid}` },
      payload: { locked: true, reason: 'Kartu tertinggal di rumah' },
    })
    expect(lockRes.statusCode).toBe(200)
    expect(lockRes.json().locked).toBe(true)

    const unlockRes = await app.inject({
      method: 'POST',
      url: `/api/guardian/students/${ahmadId}/toggle-biometric-lock`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${waliSid}` },
      payload: { locked: false },
    })
    expect(unlockRes.statusCode).toBe(200)
    expect(unlockRes.json().locked).toBe(false)

    await app.close()
  })

  it('WA Daily Recap idempoten per hari WIB dan Financial Report seimbang', async () => {
    const { app, adminSid } = await setupAdminAndSeed()

    const umkm = Array.from(memoryStore.umkmMerchants.values())[0]!
    const ahmad = Array.from(memoryStore.students.values()).find((s) => s.nis === '2026001')!

    // Top-up VA agar saldo cukup & terbitkan PIN
    const topupRes = await app.inject({
      method: 'POST',
      url: '/api/topups/simulate-va',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        vaNumber: ahmad.vaNumber,
        amountRupiah: 50000,
        bankCode: 'BSI',
        outcome: 'SETTLEMENT',
      },
    })
    expect(topupRes.statusCode).toBe(200)

    const issuePinRes = await app.inject({
      method: 'POST',
      url: '/api/pins/issue',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: { studentId: ahmad.id },
    })
    expect(issuePinRes.statusCode).toBe(200)
    const studentPin = (issuePinRes.json() as { oneTimePlaintextPin: string }).oneTimePlaintextPin

    // Pairing terminal kasir + layar santri lalu bayar Rp 10.000
    const stateRes = await app.inject({
      method: 'GET',
      url: `/api/pos/terminal/cashier-state?umkmId=${encodeURIComponent(umkm.id)}`,
      headers: { cookie: `pondok_sid=${adminSid}` },
    })
    expect(stateRes.statusCode).toBe(200)
    const pairingPin = (stateRes.json() as { terminal: { pairingPin: string } }).terminal.pairingPin

    const pairRes = await app.inject({
      method: 'POST',
      url: '/api/pos/terminal/pair',
      headers: { 'x-requested-with': 'XMLHttpRequest' },
      payload: { pairingPin },
    })
    expect(pairRes.statusCode).toBe(200)
    const displaySid = extractCookieValue(pairRes.headers['set-cookie'], 'pondok_display_sid')!

    const lockRes = await app.inject({
      method: 'POST',
      url: '/api/pos/terminal/lock-order',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: { umkmId: umkm.id, studentId: ahmad.id, amountRupiah: 10000 },
    })
    expect(lockRes.statusCode).toBe(200)

    const submitRes = await app.inject({
      method: 'POST',
      url: '/api/pos/terminal/submit-pin',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_display_sid=${displaySid}` },
      payload: { pin: studentPin },
    })
    expect(submitRes.statusCode).toBe(200)

    // Rekap harian WA pertama masuk 1 pesan
    const recap1 = await app.inject({
      method: 'POST',
      url: '/api/notifications/whatsapp/daily-recap',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {},
    })
    expect(recap1.statusCode).toBe(200)
    expect(recap1.json().queuedCount).toBe(1)

    // Panggilan kedua di hari yang sama tidak menggandakan pesan
    const recap2 = await app.inject({
      method: 'POST',
      url: '/api/notifications/whatsapp/daily-recap',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {},
    })
    expect(recap2.statusCode).toBe(200)
    expect(recap2.json().queuedCount).toBe(0)

    // Cek laporan keuangan komprehensif
    const reportRes = await app.inject({
      method: 'GET',
      url: '/api/reports/financial',
      headers: { cookie: `pondok_sid=${adminSid}` },
    })
    expect(reportRes.statusCode).toBe(200)
    const report = reportRes.json() as {
      goldenRule: { isBalanced: boolean; discrepancyRupiah: number }
      umkmRecap: Array<{ studentSalesRupiah: number; outstandingBalanceRupiah: number }>
    }
    expect(report.goldenRule.isBalanced).toBe(true)
    expect(report.goldenRule.discrepancyRupiah).toBe(0)
    expect(report.umkmRecap.some((u) => u.studentSalesRupiah === 10000)).toBe(true)

    await app.close()
  })

  it('Snapshot persistensi menyimpan dan memulihkan BigInt saldo, Map, dan akun WALI_SANTRI secara utuh', async () => {
    const { app } = await setupAdminAndSeed()

    const findWaliUser = () =>
      Array.from(memoryStore.users.values()).find((u) => u.username === 'wali.hendra')

    const waliUser = findWaliUser()
    expect(waliUser?.guardianId).toBe('wal_2026001')

    const snapshotJson = JSON.stringify(memoryStore.serializeSnapshot())
    const expectedAccountCount = memoryStore.ledgerAccounts.size
    const ahmadBefore = Array.from(memoryStore.students.values()).find((s) => s.nis === '2026001')!
    const ahmadBalBefore = memoryStore.ledgerAccounts.get(ahmadBefore.ledgerAccountId)!.balanceRupiah

    // Simulasi server restart (reset menyisakan hanya 2 akun sistem awal, lalu dihidrasi ulang dari JSON snapshot PostgreSQL)
    memoryStore.reset()
    expect(memoryStore.students.size).toBe(0)
    expect(memoryStore.ledgerAccounts.size).toBe(2)

    memoryStore.hydrateSnapshot(JSON.parse(snapshotJson) as Record<string, unknown>)

    expect(memoryStore.ledgerAccounts.size).toBe(expectedAccountCount)
    expect(findWaliUser()?.guardianId).toBe('wal_2026001')
    const restoredBal = memoryStore.ledgerAccounts.get(ahmadBefore.ledgerAccountId)!.balanceRupiah
    expect(typeof restoredBal).toBe('bigint')
    expect(restoredBal).toBe(ahmadBalBefore)

    await app.close()
  })
})
