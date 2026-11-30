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

describe('POS Terminal pairing & lock-order flow', () => {
  beforeEach(() => {
    memoryStore.reset()
  })

  it('pairs /layar-santri via 6-digit PIN, locks order for student, and completes PIN purchase', async () => {
    const app = await buildApp({ logger: false })
    await app.ready()

    // 1. Bootstrap admin + verify TOTP
    const bootRes = await app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      headers: { 'x-requested-with': 'XMLHttpRequest' },
      payload: {
        username: 'admin_pos',
        fullName: 'Admin POS Test',
        password: 'PasswordKuat123!',
      },
    })
    expect(bootRes.statusCode).toBe(200)
    const staffSid = extractCookieValue(bootRes.headers['set-cookie'], 'pondok_sid')
    expect(staffSid).toBeTruthy()
    const bootJson = bootRes.json() as { totpSetup: { secret: string } }
    const totpCode = generateTotpCode(bootJson.totpSetup.secret)

    const totpRes = await app.inject({
      method: 'POST',
      url: '/api/auth/totp/enable',
      headers: {
        'x-requested-with': 'XMLHttpRequest',
        cookie: `pondok_sid=${staffSid}`,
      },
      payload: { code: totpCode },
    })
    expect(totpRes.statusCode).toBe(200)

    // 2. Load pilot seed data
    const pilotRes = await app.inject({
      method: 'POST',
      url: '/api/master/seed-pilot',
      headers: {
        'x-requested-with': 'XMLHttpRequest',
        cookie: `pondok_sid=${staffSid}`,
      },
    })
    expect(pilotRes.statusCode).toBe(200)

    // 3. Get POS classes & UMKM
    const classesRes = await app.inject({
      method: 'GET',
      url: '/api/pos/classes',
      headers: { cookie: `pondok_sid=${staffSid}` },
    })
    expect(classesRes.statusCode).toBe(200)
    const classesBody = classesRes.json() as {
      classes: Array<{ id: string }>
      umkm: Array<{ id: string }>
    }
    const classId = classesBody.classes[0]!.id
    const umkmId = classesBody.umkm[0]!.id

    // 4. Lookup student & issue PIN
    const lookupRes = await app.inject({
      method: 'GET',
      url: `/api/pos/lookup?classId=${encodeURIComponent(classId)}`,
      headers: { cookie: `pondok_sid=${staffSid}` },
    })
    expect(lookupRes.statusCode).toBe(200)
    const studentId = (lookupRes.json() as { students: Array<{ id: string }> }).students[0]!.id

    const issuePinRes = await app.inject({
      method: 'POST',
      url: '/api/pins/issue',
      headers: {
        'x-requested-with': 'XMLHttpRequest',
        cookie: `pondok_sid=${staffSid}`,
      },
      payload: { studentId },
    })
    expect(issuePinRes.statusCode).toBe(200)
    const studentPin = (issuePinRes.json() as { oneTimePlaintextPin: string }).oneTimePlaintextPin

    // 5. Simulate VA topup so student has sufficient balance
    const student = memoryStore.students.get(studentId)!
    const topupRes = await app.inject({
      method: 'POST',
      url: '/api/topups/simulate-va',
      headers: {
        'x-requested-with': 'XMLHttpRequest',
        cookie: `pondok_sid=${staffSid}`,
      },
      payload: {
        vaNumber: student.vaNumber,
        amountRupiah: 50000,
        bankCode: 'BSI',
        outcome: 'SETTLEMENT',
      },
    })
    expect(topupRes.statusCode).toBe(200)

    // 6. Cashier state & generate 6-digit pairing PIN
    const stateRes = await app.inject({
      method: 'GET',
      url: `/api/pos/terminal/cashier-state?umkmId=${encodeURIComponent(umkmId)}`,
      headers: { cookie: `pondok_sid=${staffSid}` },
    })
    expect(stateRes.statusCode).toBe(200)
    const pairingPin = (stateRes.json() as { terminal: { pairingPin: string } }).terminal.pairingPin
    expect(pairingPin).toMatch(/^\d{6}$/)

    // 7. Pair /layar-santri device with 6-digit PIN
    const pairRes = await app.inject({
      method: 'POST',
      url: '/api/pos/terminal/pair',
      headers: { 'x-requested-with': 'XMLHttpRequest' },
      payload: { pairingPin },
    })
    expect(pairRes.statusCode).toBe(200)
    const displaySid = extractCookieValue(pairRes.headers['set-cookie'], 'pondok_display_sid')
    expect(displaySid).toBeTruthy()

    // 8. Cashier locks order for the student -> must return 200 AWAITING_PIN
    const lockRes = await app.inject({
      method: 'POST',
      url: '/api/pos/terminal/lock-order',
      headers: {
        'x-requested-with': 'XMLHttpRequest',
        cookie: `pondok_sid=${staffSid}`,
      },
      payload: {
        umkmId,
        studentId,
        amountRupiah: 5000,
      },
    })
    expect(lockRes.statusCode).toBe(200)
    const lockBody = lockRes.json() as { terminal: { status: string; amountRupiah: number } }
    expect(lockBody.terminal.status).toBe('AWAITING_PIN')
    expect(lockBody.terminal.amountRupiah).toBe(5000)

    // 9. /layar-santri submits student 4-digit PIN
    const submitRes = await app.inject({
      method: 'POST',
      url: '/api/pos/terminal/submit-pin',
      headers: {
        'x-requested-with': 'XMLHttpRequest',
        cookie: `pondok_display_sid=${displaySid}`,
      },
      payload: { pin: studentPin },
    })
    expect(submitRes.statusCode).toBe(200)
    const submitBody = submitRes.json() as {
      terminal: { status: string; lastReceipt: { amountRupiah: number } }
    }
    expect(submitBody.terminal.status).toBe('PAID')
    expect(submitBody.terminal.lastReceipt.amountRupiah).toBe(5000)

    await app.close()
  })

  it('supports student photo upload/URL, semicolon CSV import, and Ustadz-Santri PIN activation flow', async () => {
    const app = await buildApp({ logger: false })
    await app.ready()

    // 1. Bootstrap Admin
    const bootRes = await app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      headers: { 'x-requested-with': 'XMLHttpRequest' },
      payload: {
        username: 'admin_ust',
        fullName: 'Admin Keuangan',
        password: 'PasswordKuat123!',
      },
    })
    const adminSid = extractCookieValue(bootRes.headers['set-cookie'], 'pondok_sid')!
    const adminTotp = generateTotpCode(
      (bootRes.json() as { totpSetup: { secret: string } }).totpSetup.secret,
    )
    await app.inject({
      method: 'POST',
      url: '/api/auth/totp/enable',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: { code: adminTotp },
    })

    // 2. Seed pilot (creates 7A Putra class, wali_7a user, students, etc.)
    const pilotRes = await app.inject({
      method: 'POST',
      url: '/api/master/seed-pilot',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
    })
    expect(pilotRes.statusCode).toBe(200)

    // 3. Import CSV with semicolon delimiter (Excel Indonesia format)
    const csvRes = await app.inject({
      method: 'POST',
      url: '/api/master/import-csv',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        csvText:
          'nis;nama;kelas;jenjang;gender;absen;nama_wali;wa_wali;foto_url\n2026999;Umar Bakri;7A Putra (Pilot);MTs Kelas 7;PUTRA;19;Bpk. Umar;081234567999;https://example.com/umar.jpg',
      },
    })
    expect(csvRes.statusCode).toBe(200)
    expect((csvRes.json() as { importedCount: number }).importedCount).toBe(1)

    // 4. Create Ustadz/Wali Kelas user & login as Ustadz
    const studentsRes = await app.inject({
      method: 'GET',
      url: '/api/master/students',
      headers: { cookie: `pondok_sid=${adminSid}` },
    })
    const students = (studentsRes.json() as { students: Array<{ id: string; classId: string }> })
      .students
    const targetStu = students[0]!

    const createUstadz = await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {
        username: 'ustadz_kelas',
        fullName: 'Ustadz Ahmad',
        role: 'WALI_KELAS',
        password: 'PasswordUstadz123!',
        assignedClassIds: [targetStu.classId],
      },
    })
    expect(createUstadz.statusCode).toBe(200)

    const loginUstadz = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-requested-with': 'XMLHttpRequest' },
      payload: { username: 'ustadz_kelas', password: 'PasswordUstadz123!' },
    })
    expect(loginUstadz.statusCode).toBe(200)
    const ustadzSid = extractCookieValue(loginUstadz.headers['set-cookie'], 'pondok_sid')!

    // 5. Ustadz updates student photo (base64 JPEG allowed, SVG rejected)
    const badSvgRes = await app.inject({
      method: 'PATCH',
      url: `/api/master/students/${targetStu.id}/photo`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${ustadzSid}` },
      payload: { photoUrl: 'data:image/svg+xml;base64,PHN2Zz4=' },
    })
    expect(badSvgRes.statusCode).toBe(400)

    const goodPhotoRes = await app.inject({
      method: 'PATCH',
      url: `/api/master/students/${targetStu.id}/photo`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${ustadzSid}` },
      payload: { photoUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==' },
    })
    expect(goodPhotoRes.statusCode).toBe(200)

    // 6. Ustadz hands phone to student -> student inputs 4-digit PIN (e.g., 5839)
    const actReqRes = await app.inject({
      method: 'POST',
      url: '/api/pins/activation-requests',
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${ustadzSid}` },
      payload: {
        studentId: targetStu.id,
        pin: '5839',
        confirmPin: '5839',
      },
    })
    expect(actReqRes.statusCode).toBe(200)
    const reqId = (actReqRes.json() as { request: { id: string } }).request.id

    // 7. Admin/Keuangan confirms the student's PIN activation (two-person check passes)
    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/pins/reset-requests/${reqId}/confirm`,
      headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `pondok_sid=${adminSid}` },
      payload: {},
    })
    expect(confirmRes.statusCode).toBe(200)
    const confirmBody = confirmRes.json() as {
      oneTimePlaintextPin: string | null
      activatedFromStudentInput: boolean
    }
    expect(confirmBody.activatedFromStudentInput).toBe(true)
    expect(confirmBody.oneTimePlaintextPin).toBeNull()

    // 8. Ustadz sees active notification & student marked AKTIF
    const ustadzPinsRes = await app.inject({
      method: 'GET',
      url: '/api/pins',
      headers: { cookie: `pondok_sid=${ustadzSid}` },
    })
    expect(ustadzPinsRes.statusCode).toBe(200)
    const ustadzPinsBody = ustadzPinsRes.json() as {
      unreadCount: number
      students: Array<{ studentId: string; pinStatus: string }>
      notifications: Array<{ id: string; status: string }>
    }
    expect(ustadzPinsBody.unreadCount).toBe(1)
    expect(ustadzPinsBody.notifications[0]?.status).toBe('DISETUJUI')
    expect(ustadzPinsBody.students.find((s) => s.studentId === targetStu.id)?.pinStatus).toBe(
      'AKTIF',
    )

    await app.close()
  })
})

