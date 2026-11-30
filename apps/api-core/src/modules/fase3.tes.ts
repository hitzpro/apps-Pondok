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
      username: 'admin_f3',
      fullName: 'Admin Fase Tiga',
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

  // Buat Staf Keuangan kedua (untuk uji two-person / maker-checker)
  const staffCreate = await app.inject({
    method: 'POST',
    url: '/api/users',
    headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
    payload: {
      username: 'staf_f3',
      fullName: 'Staf Keuangan Dua',
      role: 'STAF_KEUANGAN',
      password: 'PasswordStaf123!',
      assignedClassIds: ['cls_7a_putra'],
    },
  })
  expect(staffCreate.statusCode).toBe(200)

  const staffLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { 'x-requested-with': 'XMLHttpRequest' },
    payload: { username: 'staf_f3', password: 'PasswordStaf123!' },
  })
  expect(staffLogin.statusCode).toBe(200)
  const staffSid = extractCookieValue(staffLogin.headers['set-cookie'], 'pondok_sid')!
  const staffLoginJson = staffLogin.json() as {
    totpPending: boolean
    totpSetup: { secret: string } | null
  }
  if (staffLoginJson.totpPending && staffLoginJson.totpSetup) {
    const staffTotpRes = await app.inject({
      method: 'POST',
      url: '/api/auth/totp/enable',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${staffSid}` },
      payload: { code: generateTotpCode(staffLoginJson.totpSetup.secret) },
    })
    expect(staffTotpRes.statusCode).toBe(200)
  }

  return { app, adminSid, staffSid }
}

describe('Fase 3: Biometrik, Settlement UMKM, Tutup Shift, WhatsApp Outbox, Dompet Kolektif', () => {
  beforeEach(() => {
    memoryStore.reset()
  })

  it('enforces two-person biometric enrollment, completes NFC/RFID POS checkout, and locks biometric on 3 failures while PIN remains usable', async () => {
    const { app, adminSid, staffSid } = await setupAdminAndSeed()

    const students = Array.from(memoryStore.students.values())
    const student = students[0]!
    const umkm = Array.from(memoryStore.umkmMerchants.values())[0]!

    // Top-up VA agar saldo cukup
    const topupRes = await app.inject({
      method: 'POST',
      url: '/api/topups/simulate-va',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        vaNumber: student.vaNumber,
        amountRupiah: 200000,
        bankCode: 'BSI',
        outcome: 'SETTLEMENT',
      },
    })
    expect(topupRes.statusCode).toBe(200)

    // Terbitkan PIN santri untuk uji fallback
    const pinIssueRes = await app.inject({
      method: 'POST',
      url: '/api/pins/issue',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: { studentId: student.id },
    })
    expect(pinIssueRes.statusCode).toBe(200)
    const studentPin = (pinIssueRes.json() as { oneTimePlaintextPin: string }).oneTimePlaintextPin

    // Ajukan pendaftaran Kartu NFC / RFID oleh admin
    const bioReqRes = await app.inject({
      method: 'POST',
      url: '/api/biometrics/enroll-requests',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        studentId: student.id,
        method: 'RFID_NFC',
        label: 'Kartu Pelajar RFID #01',
        credentialId: 'NFC-UID-88442211',
        tokenSecret: 'NFC-SECRET-88442211',
        note: 'Aktivasi kartu kantin',
      },
    })
    expect(bioReqRes.statusCode).toBe(200)
    const bioReqId = (bioReqRes.json() as { request: { id: string } }).request.id

    // Self-confirm oleh pengaju wajib ditolak (403)
    const selfConfirmRes = await app.inject({
      method: 'POST',
      url: `/api/biometrics/enroll-requests/${bioReqId}/confirm`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {},
    })
    expect(selfConfirmRes.statusCode).toBe(403)

    // Konfirmasi oleh staf kedua berhasil (200)
    const staffConfirmRes = await app.inject({
      method: 'POST',
      url: `/api/biometrics/enroll-requests/${bioReqId}/confirm`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${staffSid}` },
      payload: {},
    })
    expect(staffConfirmRes.statusCode).toBe(200)
    const bioCredId = (staffConfirmRes.json() as { credential: { id: string } }).credential.id

    // Pair terminal kasir <-> layar santri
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
    expect(pairRes.statusCode).toBe(200)
    const displaySid = extractCookieValue(pairRes.headers['set-cookie'], 'pondok_display_sid')!

    // Kasir kunci nominal belanja 20.000 (dalam batas harian default 25.000)
    const lockRes = await app.inject({
      method: 'POST',
      url: '/api/pos/terminal/lock-order',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: { umkmId: umkm.id, studentId: student.id, amountRupiah: 20000 },
    })
    expect(lockRes.statusCode).toBe(200)
    const lockJson = lockRes.json() as {
      terminal: { student: { biometricMethods: Array<{ method: string }> } | null }
    }
    expect(lockJson.terminal.student?.biometricMethods.some((b) => b.method === 'RFID_NFC')).toBe(
      true,
    )

    // Minta challenge sekali pakai dari /layar-santri
    const chalRes = await app.inject({
      method: 'POST',
      url: '/api/pos/terminal/biometric-challenge',
      headers: {
        'x-requested-with': 'XMLHttpRequest',
        cookie: `pondok_display_sid=${displaySid}`,
      },
      payload: {},
    })
    expect(chalRes.statusCode).toBe(200)
    const challengeId = (chalRes.json() as { challengeId: string }).challengeId

    // Submit kartu NFC valid -> PAID
    const submitBioRes = await app.inject({
      method: 'POST',
      url: '/api/pos/terminal/submit-biometric',
      headers: {
        'x-requested-with': 'XMLHttpRequest',
        cookie: `pondok_display_sid=${displaySid}`,
      },
      payload: {
        challengeId,
        credentialId: 'NFC-UID-88442211',
        tokenSecret: 'NFC-SECRET-88442211',
      },
    })
    expect(submitBioRes.statusCode).toBe(200)
    expect((submitBioRes.json() as { terminal: { status: string } }).terminal.status).toBe('PAID')

    // Uji 3x gagal biometrik mengunci kredensial, namun fallback PIN tetap berjalan
    for (let i = 0; i < 3; i++) {
      await app.inject({
        method: 'POST',
        url: '/api/pos/terminal/lock-order',
        headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
        payload: { umkmId: umkm.id, studentId: student.id, amountRupiah: 2000 },
      })
      const cRes = await app.inject({
        method: 'POST',
        url: '/api/pos/terminal/biometric-challenge',
        headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_display_sid=${displaySid}` },
        payload: {},
      })
      const cid = (cRes.json() as { challengeId: string }).challengeId
      const failRes = await app.inject({
        method: 'POST',
        url: '/api/pos/terminal/submit-biometric',
        headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_display_sid=${displaySid}` },
        payload: {
          challengeId: cid,
          credentialId: 'NFC-UID-88442211',
          tokenSecret: 'SALAH-TOKEN',
        },
      })
      expect([401, 403]).toContain(failRes.statusCode)
    }

    expect(memoryStore.studentBiometrics.get(bioCredId)?.isLocked).toBe(true)

    // Fallback ke PIN 4-digit harus berhasil
    const pinFallbackRes = await app.inject({
      method: 'POST',
      url: '/api/pos/terminal/submit-pin',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_display_sid=${displaySid}` },
      payload: { pin: studentPin },
    })
    expect(pinFallbackRes.statusCode).toBe(200)

    await app.close()
  })

  it('supports UMKM Settlement maker-checker + H-1 cash pickup digital voucher, POS shift closing, WA outbox, and Collective Fund with Ustadz PIN payment', async () => {
    const { app, adminSid, staffSid } = await setupAdminAndSeed()
    const allStudents = Array.from(memoryStore.students.values())
    const student = allStudents[0]!
    const student2 = allStudents[1]!
    const umkm = Array.from(memoryStore.umkmMerchants.values())[0]!

    // Buat akun Wali Kelas untuk menguji alur bayar iuran via PIN Santri di HP Ustadz
    const waliCreate = await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        username: 'ustadz_7a',
        fullName: 'Ustadz Wali Kelas 7A',
        role: 'WALI_KELAS',
        password: 'PasswordWali123!',
        assignedClassIds: [student2.classId],
      },
    })
    expect(waliCreate.statusCode).toBe(200)
    const waliLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-requested-with': 'XMLHttpRequest' },
      payload: { username: 'ustadz_7a', password: 'PasswordWali123!' },
    })
    expect(waliLogin.statusCode).toBe(200)
    const waliSid = extractCookieValue(waliLogin.headers['set-cookie'], 'pondok_sid')!

    // 1. Top-up VA & belanja agar HAK_UMKM bertambah
    await app.inject({
      method: 'POST',
      url: '/api/topups/simulate-va',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        vaNumber: student.vaNumber,
        amountRupiah: 150000,
        bankCode: 'BSI',
        outcome: 'SETTLEMENT',
      },
    })
    await app.inject({
      method: 'POST',
      url: '/api/topups/simulate-va',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        vaNumber: student2.vaNumber,
        amountRupiah: 100000,
        bankCode: 'BSI',
        outcome: 'SETTLEMENT',
      },
    })

    const pinRes = await app.inject({
      method: 'POST',
      url: '/api/pins/issue',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: { studentId: student.id },
    })
    const pin = (pinRes.json() as { oneTimePlaintextPin: string }).oneTimePlaintextPin

    const pinRes2 = await app.inject({
      method: 'POST',
      url: '/api/pins/issue',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: { studentId: student2.id },
    })
    const pin2 = (pinRes2.json() as { oneTimePlaintextPin: string }).oneTimePlaintextPin

    const checkoutRes = await app.inject({
      method: 'POST',
      url: '/api/pos/checkout',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        umkmId: umkm.id,
        studentId: student.id,
        amountRupiah: 22000,
        pin,
        itemNote: 'Seragam & Buku',
        idempotencyKey: 'f3-pos-22000',
      },
    })
    expect(checkoutRes.statusCode).toBe(200)

    // Top-up Tunai Loket agar KAS_PONDOK mencukupi untuk pencairan tunai H-1 & panjar
    const cashTopupRes = await app.inject({
      method: 'POST',
      url: '/api/topups',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        studentId: student.id,
        type: 'TUNAI',
        amountRupiah: 50000,
        proofNote: 'Setoran tunai wali di loket',
        idempotencyKey: 'f3-tunai-50000',
      },
    })
    expect(cashTopupRes.statusCode).toBe(200)

    // 2. Penjualan Tunai Non-Santri + Tutup Shift Kasir
    const cashSaleRes = await app.inject({
      method: 'POST',
      url: '/api/pos/cash-sales',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        umkmId: umkm.id,
        amountRupiah: 15000,
        note: 'Wali Murid — Bapak Wali · Snack',
      },
    })
    expect(cashSaleRes.statusCode).toBe(200)

    const shiftRes = await app.inject({
      method: 'POST',
      url: '/api/pos/shift-close',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        umkmId: umkm.id,
        actualCashRupiah: 14500,
        note: 'Selisih receh Rp 500',
      },
    })
    expect(shiftRes.statusCode).toBe(200)
    const shiftBody = shiftRes.json() as {
      shiftClose: { expectedCashRupiah: number; actualCashRupiah: number; discrepancyRupiah: number }
    }
    expect(shiftBody.shiftClose.expectedCashRupiah).toBe(15000)
    expect(shiftBody.shiftClose.actualCashRupiah).toBe(14500)
    expect(shiftBody.shiftClose.discrepancyRupiah).toBe(-500)

    // 3. Settlement / Pencairan Tunai Real-Time (Tanpa Tutup Shift + Batas Ambil 30 Menit)
    const reqSettleRes = await app.inject({
      method: 'POST',
      url: '/api/settlements',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        umkmId: umkm.id,
        amountRupiah: 20000,
        channel: 'KAS_PONDOK',
        pickupSchedule: 'AMBIL_SEKARANG_30_MENIT',
        note: 'Tarik sore sebelum loket tutup',
      },
    })
    expect(reqSettleRes.statusCode).toBe(200)
    const settlementId = (reqSettleRes.json() as { settlement: { id: string } }).settlement.id

    // Self-approve wajib gagal (403)
    const selfApprove = await app.inject({
      method: 'POST',
      url: `/api/settlements/${settlementId}/approve`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {},
    })
    expect(selfApprove.statusCode).toBe(403)

    // Staf kedua menyetujui pencairan tunai -> SIAP_DIAMBIL + voucher AMB-... + timer 30 menit
    const okApprove = await app.inject({
      method: 'POST',
      url: `/api/settlements/${settlementId}/approve`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${staffSid}` },
      payload: {},
    })
    expect(okApprove.statusCode).toBe(200)
    const approvedSettle = (
      okApprove.json() as {
        settlement: {
          status: string
          digitalVoucherCode: string | null
          pickupExpiresAt: string | null
          cashHandedOverAt: string | null
        }
      }
    ).settlement
    expect(approvedSettle.status).toBe('SIAP_DIAMBIL')
    expect(approvedSettle.digitalVoucherCode).toMatch(/^AMB-[A-F0-9]{6}$/)
    expect(approvedSettle.pickupExpiresAt).not.toBeNull()
    expect(approvedSettle.cashHandedOverAt).toBeNull()

    // Kode bukti digital salah saat konfirmasi loket harus ditolak (400)
    const wrongHandover = await app.inject({
      method: 'POST',
      url: `/api/settlements/${settlementId}/handover`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${staffSid}` },
      payload: { pickupCode: 'AMB-000000' },
    })
    expect(wrongHandover.statusCode).toBe(400)

    // Konfirmasi serah terima tunai dalam 30 menit dengan kode benar -> DISETUJUI & tercatat di ledger
    const okHandover = await app.inject({
      method: 'POST',
      url: `/api/settlements/${settlementId}/handover`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${staffSid}` },
      payload: { pickupCode: approvedSettle.digitalVoucherCode! },
    })
    expect(okHandover.statusCode).toBe(200)
    const handedOverSettle = (
      okHandover.json() as { settlement: { status: string; cashHandedOverAt: string | null } }
    ).settlement
    expect(handedOverSettle.status).toBe('DISETUJUI')
    expect(handedOverSettle.cashHandedOverAt).not.toBeNull()

    // Serah terima ganda wajib ditolak (400)
    const dupHandover = await app.inject({
      method: 'POST',
      url: `/api/settlements/${settlementId}/handover`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${staffSid}` },
      payload: {},
    })
    expect(dupHandover.statusCode).toBe(400)

    // Uji batas waktu 30 menit: jika lewat 30 menit tidak diambil -> otomatis KADALUWARSA & saldo balik
    const reqExpireRes = await app.inject({
      method: 'POST',
      url: '/api/settlements',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        umkmId: umkm.id,
        amountRupiah: 2000,
        channel: 'KAS_PONDOK',
        note: 'Uji timeout 30 menit',
      },
    })
    expect(reqExpireRes.statusCode).toBe(200)
    const expireId = (reqExpireRes.json() as { settlement: { id: string } }).settlement.id

    const approveExpireRes = await app.inject({
      method: 'POST',
      url: `/api/settlements/${expireId}/approve`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${staffSid}` },
      payload: {},
    })
    expect(approveExpireRes.statusCode).toBe(200)

    // Simulasikan waktu 31 menit kemudian
    const storedExpire = memoryStore.umkmSettlements.get(expireId)!
    storedExpire.pickupExpiresAt = new Date(Date.now() - 60_000).toISOString()

    const listAfterExpire = await app.inject({
      method: 'GET',
      url: '/api/settlements',
      headers: { cookie: `pondok_sid=${adminSid}` },
    })
    expect(listAfterExpire.statusCode).toBe(200)
    const expiredItem = (
      listAfterExpire.json() as { settlements: Array<{ id: string; status: string }> }
    ).settlements.find((s) => s.id === expireId)
    expect(expiredItem?.status).toBe('KADALUWARSA')

    // Handover setelah kadaluwarsa wajib ditolak (400)
    const lateHandover = await app.inject({
      method: 'POST',
      url: `/api/settlements/${expireId}/handover`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${staffSid}` },
      payload: {},
    })
    expect(lateHandover.statusCode).toBe(400)

    // 4. Antrean Notifikasi WhatsApp Outbox
    const waListRes = await app.inject({
      method: 'GET',
      url: '/api/notifications/whatsapp',
      headers: { cookie: `pondok_sid=${adminSid}` },
    })
    expect(waListRes.statusCode).toBe(200)
    const outboxBefore = (waListRes.json() as { outbox: Array<{ id: string; status: string }> }).outbox
    expect(outboxBefore.length).toBeGreaterThanOrEqual(2)
    expect(outboxBefore.some((w) => w.status === 'TERJADWAL')).toBe(true)

    const waProcRes = await app.inject({
      method: 'POST',
      url: '/api/notifications/whatsapp/process',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {},
    })
    expect(waProcRes.statusCode).toBe(200)
    expect((waProcRes.json() as { sentCount: number }).sentCount).toBeGreaterThanOrEqual(2)

    // 5. Dompet Kolektif: Detail Paid/Unpaid, Bayar via PIN ke Ustadz, & Penarikan Tanpa SPJ ke Panitia
    const createFundRes = await app.inject({
      method: 'POST',
      url: '/api/collective-funds',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        name: 'Rihlah & Kemah Tahfidz 2026',
        description: 'Dana kolektif akomodasi dan konsumsi kegiatan',
        targetAmountPerStudentRupiah: 25000,
        targetClassId: student2.classId,
      },
    })
    expect(createFundRes.statusCode).toBe(200)
    const fundId = (createFundRes.json() as { fund: { id: string } }).fund.id

    // Cek detail sebelum ada yang bayar
    const detailBefore = await app.inject({
      method: 'GET',
      url: `/api/collective-funds/${fundId}`,
      headers: { cookie: `pondok_sid=${waliSid}` },
    })
    expect(detailBefore.statusCode).toBe(200)
    const beforeStatuses = (
      detailBefore.json() as { studentStatuses: Array<{ studentId: string; paid: boolean }> }
    ).studentStatuses
    expect(beforeStatuses.some((s) => s.studentId === student2.id && !s.paid)).toBe(true)

    // PIN salah dari HP Ustadz ditolak (401)
    const wrongPinPay = await app.inject({
      method: 'POST',
      url: `/api/collective-funds/${fundId}/pay-with-pin`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${waliSid}` },
      payload: {
        studentId: student2.id,
        amountRupiah: 25000,
        pin: '0000',
        note: 'Uji PIN salah',
      },
    })
    expect(wrongPinPay.statusCode).toBe(401)

    // Ustadz menerima bayar iuran santri via PIN 4-digit benar (200)
    const pinPayRes = await app.inject({
      method: 'POST',
      url: `/api/collective-funds/${fundId}/pay-with-pin`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${waliSid}` },
      payload: {
        studentId: student2.id,
        amountRupiah: 25000,
        pin: pin2,
        note: 'Iuran Rihlah via PIN di HP Ustadz',
      },
    })
    expect(pinPayRes.statusCode).toBe(200)

    // Verifikasi di detail: student2 kini berstatus paid = true dengan authMethod PIN_SANTRI
    const detailAfter = await app.inject({
      method: 'GET',
      url: `/api/collective-funds/${fundId}`,
      headers: { cookie: `pondok_sid=${waliSid}` },
    })
    expect(detailAfter.statusCode).toBe(200)
    const afterJson = detailAfter.json() as {
      studentStatuses: Array<{ studentId: string; paid: boolean; lastAuthMethod: string | null }>
      contributions: Array<{ studentId: string | null; authMethod: string }>
    }
    const stu2Status = afterJson.studentStatuses.find((s) => s.studentId === student2.id)
    expect(stu2Status?.paid).toBe(true)
    expect(stu2Status?.lastAuthMethod).toBe('PIN_SANTRI')
    expect(afterJson.contributions.some((c) => c.studentId === student2.id)).toBe(true)

    // Tambah subsidi kas tunai pondok -> total saldo dompet kegiatan jadi 100.000
    const contribCashRes = await app.inject({
      method: 'POST',
      url: `/api/collective-funds/${fundId}/contribute`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        source: 'KAS_PONDOK',
        amountRupiah: 75000,
        note: 'Subsidi Tunai Pondok',
      },
    })
    expect(contribCashRes.statusCode).toBe(200)

    // Alur realistis penarikan dana kegiatan (Ustadz ajukan -> Keuangan cek & cairkan -> Ustadz serahkan ke panitia = SELESAI tanpa SPJ)
    const reqWdrRes = await app.inject({
      method: 'POST',
      url: `/api/collective-funds/${fundId}/withdrawals`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${waliSid}` },
      payload: {
        channel: 'KAS_PONDOK',
        amountRupiah: 70000,
        recipientName: 'Panitia Rihlah (Ahmad)',
        note: 'Beli bahan & konsumsi rihlah',
      },
    })
    expect(reqWdrRes.statusCode).toBe(200)
    const wdrJson = reqWdrRes.json() as { withdrawal: { id: string; status: string } }
    expect(wdrJson.withdrawal.status).toBe('MENUNGGU_KEUANGAN')

    const appWdrRes = await app.inject({
      method: 'POST',
      url: `/api/collective-funds/${fundId}/withdrawals/${wdrJson.withdrawal.id}/approve`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {},
    })
    expect(appWdrRes.statusCode).toBe(200)
    expect((appWdrRes.json() as { withdrawal: { status: string } }).withdrawal.status).toBe(
      'DICAIRKAN',
    )

    const compWdrRes = await app.inject({
      method: 'POST',
      url: `/api/collective-funds/${fundId}/withdrawals/${wdrJson.withdrawal.id}/complete`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${waliSid}` },
      payload: {},
    })
    expect(compWdrRes.statusCode).toBe(200)
    expect((compWdrRes.json() as { withdrawal: { status: string } }).withdrawal.status).toBe(
      'SELESAI',
    )

    // Cek Golden Rule: Liabilities == Assets harus seimbang sempurna (selisih = 0)
    const ledgerRes = await app.inject({
      method: 'GET',
      url: '/api/ledger/summary',
      headers: { cookie: `pondok_sid=${adminSid}` },
    })
    expect(ledgerRes.statusCode).toBe(200)
    const ledgerSummary = (
      ledgerRes.json() as {
        goldenRule: { isBalanced: boolean; discrepancy: number; totalDompetKolektif: number }
      }
    ).goldenRule
    expect(ledgerSummary.isBalanced).toBe(true)
    expect(ledgerSummary.discrepancy).toBe(0)
    expect(ledgerSummary.totalDompetKolektif).toBe(30000)

    await app.close()
  })

  it('disables TOTP 2FA by default for local dev while preserving re-activation via ENABLE_TOTP_2FA=true', async () => {
    const prevTotpEnv = process.env.ENABLE_TOTP_2FA
    try {
      delete process.env.ENABLE_TOTP_2FA
      const localApp = await buildApp({ logger: false })
      await localApp.ready()

      const statusOff = await localApp.inject({ method: 'GET', url: '/api/auth/status' })
      expect((statusOff.json() as { totpRequired: boolean }).totpRequired).toBe(false)

      const bootOff = await localApp.inject({
        method: 'POST',
        url: '/api/auth/bootstrap',
        headers: { 'x-requested-with': 'XMLHttpRequest' },
        payload: {
          username: 'admin_local',
          fullName: 'Admin Lokal',
          password: 'PasswordKuat123!',
        },
      })
      expect(bootOff.statusCode).toBe(200)
      expect((bootOff.json() as { totpPending: boolean }).totpPending).toBe(false)
      const localSid = extractCookieValue(bootOff.headers['set-cookie'], 'pondok_sid')!

      // Endpoint terproteksi langsung bisa diakses tanpa kode TOTP
      const ledgerDirect = await localApp.inject({
        method: 'GET',
        url: '/api/ledger/summary',
        headers: { cookie: `pondok_sid=${localSid}` },
      })
      expect(ledgerDirect.statusCode).toBe(200)
      await localApp.close()

      // Uji saat ENABLE_TOTP_2FA=true diaktifkan kembali
      memoryStore.reset()
      process.env.ENABLE_TOTP_2FA = 'true'
      const strictApp = await buildApp({ logger: false })
      await strictApp.ready()

      const statusOn = await strictApp.inject({ method: 'GET', url: '/api/auth/status' })
      expect((statusOn.json() as { totpRequired: boolean }).totpRequired).toBe(true)

      const bootOn = await strictApp.inject({
        method: 'POST',
        url: '/api/auth/bootstrap',
        headers: { 'x-requested-with': 'XMLHttpRequest' },
        payload: {
          username: 'admin_strict',
          fullName: 'Admin Ketat',
          password: 'PasswordKuat123!',
        },
      })
      expect(bootOn.statusCode).toBe(200)
      const bootOnJson = bootOn.json() as { totpPending: boolean; totpSetup: { secret: string } | null }
      expect(bootOnJson.totpPending).toBe(true)
      expect(bootOnJson.totpSetup?.secret).toBeTruthy()
      const strictSid = extractCookieValue(bootOn.headers['set-cookie'], 'pondok_sid')!

      // Sebelum verifikasi TOTP, akses ledger ditolak (403 TOTP_SETUP_REQUIRED)
      const blocked = await strictApp.inject({
        method: 'GET',
        url: '/api/ledger/summary',
        headers: { cookie: `pondok_sid=${strictSid}` },
      })
      expect(blocked.statusCode).toBe(403)
      expect((blocked.json() as { code: string }).code).toBe('TOTP_SETUP_REQUIRED')

      const enableRes = await strictApp.inject({
        method: 'POST',
        url: '/api/auth/totp/enable',
        headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${strictSid}` },
        payload: { code: generateTotpCode(bootOnJson.totpSetup!.secret) },
      })
      expect(enableRes.statusCode).toBe(200)

      const unblocked = await strictApp.inject({
        method: 'GET',
        url: '/api/ledger/summary',
        headers: { cookie: `pondok_sid=${strictSid}` },
      })
      expect(unblocked.statusCode).toBe(200)

      await strictApp.close()
    } finally {
      if (prevTotpEnv === undefined) {
        delete process.env.ENABLE_TOTP_2FA
      } else {
        process.env.ENABLE_TOTP_2FA = prevTotpEnv
      }
    }
  })
})
