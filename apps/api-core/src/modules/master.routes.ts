import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { memoryStore } from '@pondok/db'
import { generateUniqueVaNumber, hashPassword, parseMasterCsv } from '@pondok/domain'
import {
  createAcademicYearSchema,
  createClassSchema,
  createGuardianSchema,
  createStudentSchema,
  createUmkmSchema,
  csvImportSchema,
  updateStudentPhotoSchema,
  updateStudentStatusSchema,
} from '@pondok/shared'
import {
  getAllowedClassIdsForUser,
  getClientTerminal,
  requireAuth,
  requireRoles,
} from '../plugins/auth'

const PHOTO_STORAGE_DIR = path.resolve(process.cwd(), 'uploads', 'photos')
const SAFE_PHOTO_FILENAME_REGEX = /^[a-zA-Z0-9_-]+\.(jpg|png|webp)$/

function maybeSavePhotoToDisk(studentNis: string, dataUrl: string): string {
  if (process.env.PHOTO_STORAGE_MODE?.trim().toLowerCase() !== 'disk') {
    return dataUrl
  }
  const match = dataUrl.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/)
  if (!match) return dataUrl
  const ext = match[1] === 'jpeg' ? 'jpg' : match[1]
  const safeNis = studentNis.replace(/[^a-zA-Z0-9_-]/g, '_')
  const fileName = `${safeNis}_${Date.now()}.${ext}`
  if (!SAFE_PHOTO_FILENAME_REGEX.test(fileName)) return dataUrl

  fs.mkdirSync(PHOTO_STORAGE_DIR, { recursive: true })
  const resolved = path.resolve(PHOTO_STORAGE_DIR, fileName)
  if (!resolved.startsWith(PHOTO_STORAGE_DIR + path.sep)) {
    return dataUrl
  }
  fs.writeFileSync(resolved, Buffer.from(match[2]!, 'base64'))
  return `/api/media/photos/${fileName}`
}

export async function registerMasterRoutes(api: FastifyInstance) {
  api.get('/media/photos/:filename', async (req, reply) => {
    const ctx = await requireAuth(req, reply)
    if (!ctx) return

    const { filename } = req.params as { filename: string }
    if (!SAFE_PHOTO_FILENAME_REGEX.test(filename)) {
      return reply.code(400).send({ error: 'Nama file foto tidak valid' })
    }

    const resolved = path.resolve(PHOTO_STORAGE_DIR, filename)
    if (!resolved.startsWith(PHOTO_STORAGE_DIR + path.sep)) {
      return reply.code(403).send({ error: 'Akses file ditolak' })
    }
    if (!fs.existsSync(resolved)) {
      return reply.code(404).send({ error: 'Foto tidak ditemukan' })
    }

    const ext = path.extname(filename).toLowerCase()
    const contentType =
      ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
    reply.header('Content-Type', contentType)
    reply.header('Cache-Control', 'private, max-age=3600')
    return reply.send(fs.readFileSync(resolved))
  })
  // Tahun Ajaran
  api.get('/master/academic-years', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'WALI_KELAS',
      'PIMPINAN',
    ])
    if (!ctx) return
    return { academicYears: Array.from(memoryStore.academicYears.values()) }
  })

  api.post('/master/academic-years', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN'])
    if (!ctx) return

    const parsed = createAcademicYearSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input tahun ajaran tidak valid' })
    }

    const dup = Array.from(memoryStore.academicYears.values()).some(
      (y) => y.name.toLowerCase() === parsed.data.name.toLowerCase(),
    )
    if (dup) return reply.code(409).send({ error: 'Tahun ajaran sudah ada' })

    if (parsed.data.isActive) {
      for (const y of memoryStore.academicYears.values()) y.isActive = false
    }

    const record = {
      id: `ay_${crypto.randomUUID()}`,
      name: parsed.data.name,
      isActive: parsed.data.isActive,
      createdAt: new Date().toISOString(),
    }
    memoryStore.academicYears.set(record.id, record)

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'CREATE_ACADEMIC_YEAR',
      targetType: 'ACADEMIC_YEAR',
      targetId: record.id,
      terminal: getClientTerminal(req),
      reason: null,
      metadataJson: { name: record.name },
    })

    return { academicYear: record }
  })

  // Kelas (terbatas oleh ruang lingkup RBAC)
  api.get('/master/classes', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'WALI_KELAS',
      'PIMPINAN',
    ])
    if (!ctx) return

    const allowed = getAllowedClassIdsForUser(ctx.user)
    const list = Array.from(memoryStore.classes.values()).filter(
      (c) => allowed === null || allowed.has(c.id),
    )
    return { classes: list }
  })

  api.post('/master/classes', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN'])
    if (!ctx) return

    const parsed = createClassSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input kelas tidak valid', details: parsed.error.flatten() })
    }

    if (!memoryStore.academicYears.has(parsed.data.academicYearId)) {
      return reply.code(404).send({ error: 'Tahun ajaran tidak ditemukan' })
    }

    const dup = Array.from(memoryStore.classes.values()).some(
      (c) => c.name.toLowerCase() === parsed.data.name.toLowerCase(),
    )
    if (dup) return reply.code(409).send({ error: `Nama kelas ${parsed.data.name} sudah ada` })

    if (parsed.data.waliKelasUserId) {
      const wali = memoryStore.users.get(parsed.data.waliKelasUserId)
      if (!wali || wali.role !== 'WALI_KELAS') {
        return reply.code(400).send({ error: 'Pengguna yang dipilih bukan berperan WALI_KELAS' })
      }
    }

    const cls = {
      id: `cls_${crypto.randomUUID()}`,
      academicYearId: parsed.data.academicYearId,
      name: parsed.data.name,
      level: parsed.data.level,
      gender: parsed.data.gender,
      waliKelasUserId: parsed.data.waliKelasUserId ?? null,
      createdAt: new Date().toISOString(),
    }
    memoryStore.classes.set(cls.id, cls)

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'CREATE_CLASS',
      targetType: 'CLASS',
      targetId: cls.id,
      terminal: getClientTerminal(req),
      reason: null,
      metadataJson: { name: cls.name },
    })

    return { class: cls }
  })

  // Wali Murid
  api.get('/master/guardians', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'WALI_KELAS',
      'PIMPINAN',
    ])
    if (!ctx) return
    return { guardians: Array.from(memoryStore.guardians.values()) }
  })

  api.post('/master/guardians', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'WALI_KELAS'])
    if (!ctx) return

    const parsed = createGuardianSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input wali tidak valid', details: parsed.error.flatten() })
    }

    const dup = Array.from(memoryStore.guardians.values()).some(
      (g) => g.whatsappNumber === parsed.data.whatsappNumber,
    )
    if (dup) {
      return reply.code(409).send({ error: 'Nomor WhatsApp wali sudah terdaftar' })
    }

    const guardian = {
      id: `wal_${crypto.randomUUID()}`,
      fullName: parsed.data.fullName,
      whatsappNumber: parsed.data.whatsappNumber,
      whatsappVerified: parsed.data.whatsappVerified,
      createdAt: new Date().toISOString(),
    }
    memoryStore.guardians.set(guardian.id, guardian)

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'CREATE_GUARDIAN',
      targetType: 'GUARDIAN',
      targetId: guardian.id,
      terminal: getClientTerminal(req),
      reason: null,
      metadataJson: { fullName: guardian.fullName },
    })

    return { guardian }
  })

  // Santri (dengan RBAC scoping + sembunyikan saldo untuk WALI_KELAS)
  api.get('/master/students', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'WALI_KELAS',
      'PIMPINAN',
    ])
    if (!ctx) return

    const allowed = getAllowedClassIdsForUser(ctx.user)
    const canViewBalance = ctx.user.role !== 'WALI_KELAS'

    const students = Array.from(memoryStore.students.values())
      .filter((s) => allowed === null || allowed.has(s.classId))
      .map((s) => {
        const cls = memoryStore.classes.get(s.classId)
        const guardian = memoryStore.guardians.get(s.guardianId)
        const acc = memoryStore.ledgerAccounts.get(s.ledgerAccountId)
        return {
          id: s.id,
          nis: s.nis,
          fullName: s.fullName,
          classId: s.classId,
          className: cls?.name ?? '-',
          absenNo: s.absenNo,
          photoUrl: s.photoUrl,
          guardianId: s.guardianId,
          guardianName: guardian?.fullName ?? '-',
          guardianWhatsapp: guardian?.whatsappNumber ?? '-',
          status: s.status,
          dailyLimitRupiah: Number(s.dailyLimitRupiah),
          vaNumber: s.vaNumber,
          ledgerAccountId: canViewBalance ? s.ledgerAccountId : null,
          balanceRupiah: canViewBalance ? Number(acc?.balanceRupiah ?? 0n) : null,
          createdAt: s.createdAt,
        }
      })

    return { students }
  })

  api.post('/master/students', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'WALI_KELAS'])
    if (!ctx) return

    const parsed = createStudentSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input santri tidak valid', details: parsed.error.flatten() })
    }

    const { nis, fullName, classId, absenNo, photoUrl, guardianId, status, dailyLimitRupiah } =
      parsed.data

    const allowed = getAllowedClassIdsForUser(ctx.user)
    if (allowed !== null && !allowed.has(classId)) {
      return reply.code(403).send({ error: 'Anda hanya dapat menambah santri di kelas Anda sendiri' })
    }

    if (!memoryStore.classes.has(classId)) {
      return reply.code(404).send({ error: 'Kelas tidak ditemukan' })
    }
    if (!memoryStore.guardians.has(guardianId)) {
      return reply.code(404).send({ error: 'Wali tidak ditemukan' })
    }

    const dupNis = Array.from(memoryStore.students.values()).some((s) => s.nis === nis)
    if (dupNis) return reply.code(409).send({ error: `NIS ${nis} sudah terdaftar` })

    const dupAbsen = Array.from(memoryStore.students.values()).some(
      (s) => s.classId === classId && s.absenNo === absenNo,
    )
    if (dupAbsen) {
      return reply.code(409).send({ error: `Nomor absen ${absenNo} sudah dipakai di kelas ini` })
    }

    const now = new Date().toISOString()
    const studentId = `stu_${crypto.randomUUID()}`
    const ledgerAccountId = `acc_stu_${studentId}`

    memoryStore.ledgerAccounts.set(ledgerAccountId, {
      id: ledgerAccountId,
      type: 'DOMPET_SANTRI',
      ownerId: studentId,
      label: `Dompet Santri ${fullName} (${nis})`,
      balanceRupiah: 0n,
      createdAt: now,
    })

    const vaNumber = generateUniqueVaNumber(memoryStore, nis)
    const student = {
      id: studentId,
      nis,
      fullName,
      classId,
      absenNo,
      photoUrl,
      guardianId,
      status,
      dailyLimitRupiah:
        typeof dailyLimitRupiah === 'number'
          ? BigInt(dailyLimitRupiah)
          : memoryStore.policy.defaultDailyLimitRupiah,
      vaNumber,
      ledgerAccountId,
      createdAt: now,
    }
    memoryStore.students.set(student.id, student)

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'CREATE_STUDENT',
      targetType: 'STUDENT',
      targetId: student.id,
      terminal: getClientTerminal(req),
      reason: null,
      metadataJson: { nis, fullName, classId, absenNo, vaNumber },
    })

    return {
      student: {
        ...student,
        dailyLimitRupiah: Number(student.dailyLimitRupiah),
      },
    }
  })

  api.patch('/master/students/:id/status', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'WALI_KELAS'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const student = memoryStore.students.get(id)
    if (!student) return reply.code(404).send({ error: 'Santri tidak ditemukan' })

    const allowed = getAllowedClassIdsForUser(ctx.user)
    if (allowed !== null && !allowed.has(student.classId)) {
      return reply.code(403).send({ error: 'Tidak memiliki akses ke kelas santri ini' })
    }

    const parsed = updateStudentStatusSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Status dan alasan wajib diisi' })
    }

    const oldStatus = student.status
    student.status = parsed.data.status

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'UPDATE_STUDENT_STATUS',
      targetType: 'STUDENT',
      targetId: student.id,
      terminal: getClientTerminal(req),
      reason: parsed.data.reason,
      metadataJson: { from: oldStatus, to: student.status },
    })

    return {
      student: {
        ...student,
        dailyLimitRupiah: Number(student.dailyLimitRupiah),
      },
    }
  })

  api.patch('/master/students/:id/photo', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'WALI_KELAS'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const student = memoryStore.students.get(id)
    if (!student) return reply.code(404).send({ error: 'Santri tidak ditemukan' })

    const allowed = getAllowedClassIdsForUser(ctx.user)
    if (allowed !== null && !allowed.has(student.classId)) {
      return reply.code(403).send({ error: 'Anda hanya dapat mengubah foto santri di kelas tugas Anda' })
    }

    const parsed = updateStudentPhotoSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Format foto tidak valid',
      })
    }

    const raw = parsed.data.photoUrl.trim()
    const nextPhotoUrl =
      raw.length === 0
        ? `/foto-placeholder/${student.nis}`
        : raw.startsWith('data:image/')
          ? maybeSavePhotoToDisk(student.nis, raw)
          : raw
    const mode = raw.length === 0 ? 'RESET' : raw.startsWith('data:image/') ? 'UPLOAD' : 'URL'
    student.photoUrl = nextPhotoUrl

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'UPDATE_STUDENT_PHOTO',
      targetType: 'STUDENT',
      targetId: student.id,
      terminal: getClientTerminal(req),
      reason: `Perbarui foto santri (${mode})`,
      metadataJson: { studentNis: student.nis, mode },
    })

    return {
      student: {
        ...student,
        dailyLimitRupiah: Number(student.dailyLimitRupiah),
      },
    }
  })

  // UMKM
  api.get('/master/umkm', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'PIMPINAN',
      'UMKM',
    ])
    if (!ctx) return

    const list = Array.from(memoryStore.umkmMerchants.values())
      .filter((u) => ctx.user.role !== 'UMKM' || u.userId === ctx.user.id)
      .map((u) => {
        const acc = memoryStore.ledgerAccounts.get(u.ledgerAccountId)
        return {
          ...u,
          balanceRupiah: Number(acc?.balanceRupiah ?? 0n),
        }
      })

    return { umkm: list }
  })

  api.post('/master/umkm', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN'])
    if (!ctx) return

    const parsed = createUmkmSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input UMKM tidak valid' })
    }

    const ownerUser = memoryStore.users.get(parsed.data.userId)
    if (!ownerUser || ownerUser.role !== 'UMKM') {
      return reply.code(400).send({ error: 'Pengguna yang dipilih harus berperan UMKM' })
    }

    const now = new Date().toISOString()
    const umkmId = `umk_${crypto.randomUUID()}`
    const ledgerAccountId = `acc_umk_${umkmId}`

    memoryStore.ledgerAccounts.set(ledgerAccountId, {
      id: ledgerAccountId,
      type: 'HAK_UMKM',
      ownerId: umkmId,
      label: `Hak UMKM ${parsed.data.name}`,
      balanceRupiah: 0n,
      createdAt: now,
    })

    const record = {
      id: umkmId,
      name: parsed.data.name,
      category: parsed.data.category,
      userId: parsed.data.userId,
      settlementRule: parsed.data.settlementRule,
      ledgerAccountId,
      createdAt: now,
    }
    memoryStore.umkmMerchants.set(record.id, record)

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'CREATE_UMKM',
      targetType: 'UMKM',
      targetId: record.id,
      terminal: getClientTerminal(req),
      reason: null,
      metadataJson: { name: record.name, category: record.category },
    })

    return { umkm: record }
  })

  // Impor CSV Santri, Kelas, & Wali
  api.post('/master/import-csv', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'WALI_KELAS'])
    if (!ctx) return

    const parsed = csvImportSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Teks CSV wajib diisi' })
    }

    let activeAy = Array.from(memoryStore.academicYears.values()).find((y) => y.isActive)
    if (!activeAy) {
      activeAy = {
        id: `ay_${crypto.randomUUID()}`,
        name: '2026/2027',
        isActive: true,
        createdAt: new Date().toISOString(),
      }
      memoryStore.academicYears.set(activeAy.id, activeAy)
    }

    const { rows, errors } = parseMasterCsv(parsed.data.csvText)
    const rowErrors = [...errors]
    let importedCount = 0

    const allowed = getAllowedClassIdsForUser(ctx.user)

    for (const row of rows) {
      let cls = Array.from(memoryStore.classes.values()).find(
        (c) => c.name.toLowerCase() === row.className.toLowerCase(),
      )
      if (!cls) {
        if (ctx.user.role !== 'ADMIN_KEUANGAN') {
          rowErrors.push({
            line: row.line,
            message: `Kelas ${row.className} belum terdaftar dan hanya admin yang bisa membuat kelas baru`,
          })
          continue
        }
        cls = {
          id: `cls_${crypto.randomUUID()}`,
          academicYearId: activeAy.id,
          name: row.className,
          level: row.level,
          gender: row.gender,
          waliKelasUserId: null,
          createdAt: new Date().toISOString(),
        }
        memoryStore.classes.set(cls.id, cls)
      }

      if (allowed !== null && !allowed.has(cls.id)) {
        rowErrors.push({
          line: row.line,
          message: `Tidak memiliki izin impor ke kelas ${cls.name}`,
        })
        continue
      }

      const dupNis = Array.from(memoryStore.students.values()).some((s) => s.nis === row.nis)
      if (dupNis) {
        rowErrors.push({ line: row.line, message: `NIS ${row.nis} sudah ada` })
        continue
      }

      const dupAbsen = Array.from(memoryStore.students.values()).some(
        (s) => s.classId === cls.id && s.absenNo === row.absenNo,
      )
      if (dupAbsen) {
        rowErrors.push({
          line: row.line,
          message: `Nomor absen ${row.absenNo} ganda di kelas ${cls.name}`,
        })
        continue
      }

      let guardian = Array.from(memoryStore.guardians.values()).find(
        (g) => g.whatsappNumber === row.guardianWhatsapp,
      )
      if (!guardian) {
        guardian = {
          id: `wal_${crypto.randomUUID()}`,
          fullName: row.guardianName,
          whatsappNumber: row.guardianWhatsapp,
          whatsappVerified: true,
          createdAt: new Date().toISOString(),
        }
        memoryStore.guardians.set(guardian.id, guardian)
      }

      const now = new Date().toISOString()
      const studentId = `stu_${crypto.randomUUID()}`
      const ledgerAccountId = `acc_stu_${studentId}`
      memoryStore.ledgerAccounts.set(ledgerAccountId, {
        id: ledgerAccountId,
        type: 'DOMPET_SANTRI',
        ownerId: studentId,
        label: `Dompet Santri ${row.fullName} (${row.nis})`,
        balanceRupiah: 0n,
        createdAt: now,
      })

      memoryStore.students.set(studentId, {
        id: studentId,
        nis: row.nis,
        fullName: row.fullName,
        classId: cls.id,
        absenNo: row.absenNo,
        photoUrl: row.photoUrl,
        guardianId: guardian.id,
        status: 'AKTIF',
        dailyLimitRupiah: memoryStore.policy.defaultDailyLimitRupiah,
        vaNumber: generateUniqueVaNumber(memoryStore, row.nis),
        ledgerAccountId,
        createdAt: now,
      })
      importedCount += 1
    }

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'IMPORT_MASTER_CSV',
      targetType: 'STUDENT_BATCH',
      targetId: `batch_${Date.now()}`,
      terminal: getClientTerminal(req),
      reason: `Impor CSV: ${importedCount} berhasil, ${rowErrors.length} gagal`,
      metadataJson: { importedCount, errorCount: rowErrors.length },
    })

    return { importedCount, errors: rowErrors }
  })

  // Muat contoh data kelas pilot (1 kelas, beberapa santri, 1 wali kelas, 1 koperasi)
  api.post('/master/seed-pilot', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN'])
    if (!ctx) return

    if (memoryStore.classes.size > 0 || memoryStore.students.size > 0) {
      return reply.code(409).send({ error: 'Data master sudah terisi' })
    }

    const now = new Date().toISOString()
    const ay = {
      id: 'ay_2026',
      name: '2026/2027',
      isActive: true,
      createdAt: now,
    }
    memoryStore.academicYears.set(ay.id, ay)

    const waliUserId = 'usr_walikelas_7a'
    memoryStore.users.set(waliUserId, {
      id: waliUserId,
      username: 'ustadz.fauzan',
      fullName: 'Ustadz Fauzan (Wali Kelas 7A)',
      role: 'WALI_KELAS',
      passwordHash: hashPassword('PilotPondok2026!'),
      totpSecret: null,
      totpEnabled: false,
      assignedClassIds: [],
      isActive: true,
      failedLoginAttempts: 0,
      lockedUntil: null,
      createdAt: now,
    })

    const cls = {
      id: 'cls_7a_putra',
      academicYearId: ay.id,
      name: '7A Putra (Pilot)',
      level: 'MTs Kelas 7',
      gender: 'PUTRA' as const,
      waliKelasUserId: waliUserId,
      createdAt: now,
    }
    memoryStore.classes.set(cls.id, cls)

    const sampleStudents = [
      { nis: '2026001', name: 'Ahmad Zaki', absen: 1, wali: 'Bpk. Hendra', wa: '081234567001' },
      { nis: '2026002', name: 'Bilal Pratama', absen: 2, wali: 'Ibu Siti Aminah', wa: '081234567002' },
      { nis: '2026003', name: 'Dzakir Rahman', absen: 3, wali: 'Bpk. Ridwan', wa: '081234567003' },
      { nis: '2026004', name: 'Fathan Alfarizi', absen: 4, wali: 'Bpk. Kurniawan', wa: '081234567004' },
      { nis: '2026005', name: 'Hamzah Maulana', absen: 5, wali: 'Ibu Nurhayati', wa: '081234567005' },
    ]

    for (const s of sampleStudents) {
      const guardianId = `wal_${s.nis}`
      memoryStore.guardians.set(guardianId, {
        id: guardianId,
        fullName: s.wali,
        whatsappNumber: s.wa,
        whatsappVerified: true,
        createdAt: now,
      })

      const studentId = `stu_${s.nis}`
      const ledgerAccountId = `acc_stu_${studentId}`
      memoryStore.ledgerAccounts.set(ledgerAccountId, {
        id: ledgerAccountId,
        type: 'DOMPET_SANTRI',
        ownerId: studentId,
        label: `Dompet Santri ${s.name} (${s.nis})`,
        balanceRupiah: 0n,
        createdAt: now,
      })

      memoryStore.students.set(studentId, {
        id: studentId,
        nis: s.nis,
        fullName: s.name,
        classId: cls.id,
        absenNo: s.absen,
        photoUrl: `/foto-placeholder/${s.nis}`,
        guardianId,
        status: 'AKTIF',
        dailyLimitRupiah: memoryStore.policy.defaultDailyLimitRupiah,
        vaNumber: generateUniqueVaNumber(memoryStore, s.nis),
        ledgerAccountId,
        createdAt: now,
      })
    }

    const umkmUserId = 'usr_umkm_koperasi'
    if (!memoryStore.users.has(umkmUserId)) {
      memoryStore.users.set(umkmUserId, {
        id: umkmUserId,
        username: 'kasir.koperasi',
        fullName: 'Kasir Koperasi Pondok',
        role: 'UMKM',
        passwordHash: hashPassword('PilotPondok2026!'),
        totpSecret: null,
        totpEnabled: false,
        assignedClassIds: [],
        isActive: true,
        failedLoginAttempts: 0,
        lockedUntil: null,
        createdAt: now,
      })
    }
    const umkmId = 'umk_koperasi_pilot'
    if (!memoryStore.umkmMerchants.has(umkmId)) {
      const umkmAccId = `acc_umk_${umkmId}`
      memoryStore.ledgerAccounts.set(umkmAccId, {
        id: umkmAccId,
        type: 'HAK_UMKM',
        ownerId: umkmId,
        label: 'Hak UMKM Koperasi Pondok (Pilot)',
        balanceRupiah: 0n,
        createdAt: now,
      })
      memoryStore.umkmMerchants.set(umkmId, {
        id: umkmId,
        name: 'Koperasi Pondok (Pilot)',
        category: 'KOPERASI',
        userId: umkmUserId,
        settlementRule: 'HARIAN',
        ledgerAccountId: umkmAccId,
        createdAt: now,
      })
    }

    const waliSantriUserId = 'usr_wali_hendra'
    if (!memoryStore.users.has(waliSantriUserId)) {
      memoryStore.users.set(waliSantriUserId, {
        id: waliSantriUserId,
        username: 'wali.hendra',
        fullName: 'Bpk. Hendra (Wali Ahmad Zaki)',
        role: 'WALI_SANTRI',
        passwordHash: hashPassword('PilotPondok2026!'),
        totpSecret: null,
        totpEnabled: false,
        assignedClassIds: [],
        guardianId: 'wal_2026001',
        isActive: true,
        failedLoginAttempts: 0,
        lockedUntil: null,
        createdAt: now,
      })
    }

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'SEED_PILOT_DATA',
      targetType: 'CLASS',
      targetId: cls.id,
      terminal: getClientTerminal(req),
      reason: 'Inisialisasi 1 kelas pilot, 5 santri contoh, dan 1 koperasi UMKM',
      metadataJson: { studentsCount: sampleStudents.length, umkmId },
    })

    return { status: 'ok', classId: cls.id, studentsCount: sampleStudents.length, umkmId }
  })
}
