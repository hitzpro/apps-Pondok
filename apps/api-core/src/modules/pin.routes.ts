import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { memoryStore } from '@pondok/db'
import {
  enqueueWhatsappMessage,
  generateStrongStudentPin,
  hashStudentPin,
  isWeakStudentPin,
} from '@pondok/domain'
import {
  issuePinSchema,
  rejectPinResetSchema,
  requestPinActivationSchema,
  requestPinResetSchema,
} from '@pondok/shared'
import {
  getAllowedClassIdsForUser,
  getClientTerminal,
  requireRoles,
} from '../plugins/auth'

export async function registerPinRoutes(api: FastifyInstance) {
  api.get('/pins', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'WALI_KELAS',
      'PIMPINAN',
    ])
    if (!ctx) return

    const allowed = getAllowedClassIdsForUser(ctx.user)

    const students = Array.from(memoryStore.students.values())
      .filter((s) => allowed === null || allowed.has(s.classId))
      .map((s) => {
        const cls = memoryStore.classes.get(s.classId)
        const pinRec = memoryStore.studentPins.get(s.id)
        const pendingReq = Array.from(memoryStore.pinResetRequests.values()).find(
          (r) => r.studentId === s.id && r.status === 'MENUNGGU',
        )
        let pinStatus:
          | 'BELUM_ADA'
          | 'AKTIF'
          | 'TERKUNCI'
          | 'MENUNGGU_AKTIVASI'
          | 'MENUNGGU_RESET' = 'BELUM_ADA'
        if (pendingReq) {
          pinStatus =
            pendingReq.kind === 'AKTIVASI_SANTRI' ? 'MENUNGGU_AKTIVASI' : 'MENUNGGU_RESET'
        } else if (pinRec) {
          pinStatus = pinRec.isLocked ? 'TERKUNCI' : 'AKTIF'
        }
        return {
          studentId: s.id,
          nis: s.nis,
          fullName: s.fullName,
          classId: s.classId,
          className: cls?.name ?? '-',
          absenNo: s.absenNo,
          photoUrl: s.photoUrl,
          studentStatus: s.status,
          pinStatus,
          failedAttempts: pinRec?.failedAttempts ?? 0,
          resetCount: pinRec?.resetCount ?? 0,
          lastChangedAt: pinRec?.lastChangedAt ?? null,
          pendingResetRequestId: pendingReq?.id ?? null,
        }
      })

    const resetRequests = Array.from(memoryStore.pinResetRequests.values())
      .filter((r) => {
        if (allowed === null) return true
        const student = memoryStore.students.get(r.studentId)
        return student ? allowed.has(student.classId) : false
      })
      .reverse()
      .map((r) => {
        const student = memoryStore.students.get(r.studentId)
        const cls = student ? memoryStore.classes.get(student.classId) : null
        const requester = memoryStore.users.get(r.requestedByUserId)
        const confirmer = r.confirmedByUserId ? memoryStore.users.get(r.confirmedByUserId) : null
        return {
          id: r.id,
          studentId: r.studentId,
          kind: r.kind,
          hasStudentInputPin: Boolean(r.pendingPinHmac),
          reason: r.reason,
          status: r.status,
          requestedByUserId: r.requestedByUserId,
          confirmedByUserId: r.confirmedByUserId,
          rejectionReason: r.rejectionReason,
          notifiedAckByRequester: r.notifiedAckByRequester,
          createdAt: r.createdAt,
          decidedAt: r.decidedAt,
          studentName: student?.fullName ?? '-',
          studentNis: student?.nis ?? '-',
          studentPhotoUrl: student?.photoUrl ?? '',
          className: cls?.name ?? '-',
          requestedByName: requester?.fullName ?? r.requestedByUserId,
          confirmedByName: confirmer?.fullName ?? null,
        }
      })

    // Daftar notifikasi & santri yang sudah aktif dikonfirmasi Staf Keuangan
    const notifications = resetRequests.filter(
      (r) => r.status === 'DISETUJUI' || r.status === 'DITOLAK',
    )

    const unreadCount = notifications.filter(
      (n) => !n.notifiedAckByRequester && n.requestedByUserId === ctx.user.id,
    ).length

    return {
      students,
      resetRequests,
      notifications,
      unreadCount,
    }
  })

  // Ustadz menyerahkan HP ke santri -> santri input PIN 4 digit pilihan sendiri -> kirim pengajuan ke Keuangan
  api.post('/pins/activation-requests', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['WALI_KELAS', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const parsed = requestPinActivationSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Format PIN 4 digit tidak valid',
      })
    }

    const { studentId, pin, confirmPin, reason } = parsed.data
    if (pin !== confirmPin) {
      return reply.code(400).send({ error: 'PIN dan konfirmasi PIN tidak sama. Mohon ulangi.' })
    }

    const student = memoryStore.students.get(studentId)
    if (!student) return reply.code(404).send({ error: 'Santri tidak ditemukan' })
    if (student.status !== 'AKTIF') {
      return reply.code(400).send({ error: `Santri berstatus ${student.status}, tidak bisa aktivasi PIN` })
    }

    const allowed = getAllowedClassIdsForUser(ctx.user)
    if (allowed !== null && !allowed.has(student.classId)) {
      return reply.code(403).send({ error: 'Wali kelas hanya dapat mengajukan aktivasi PIN kelas tugasnya' })
    }

    if (isWeakStudentPin(pin, student.nis)) {
      return reply.code(400).send({
        error:
          'PIN terlalu mudah ditebak (hindari 1234, 0000, angka kembar/berulang seperti 1122, atau 4 digit terakhir NIS). Minta santri memilih kombinasi lain.',
      })
    }

    const existingPending = Array.from(memoryStore.pinResetRequests.values()).find(
      (r) => r.studentId === student.id && r.status === 'MENUNGGU',
    )
    if (existingPending) {
      return reply.code(409).send({
        error: 'Santri ini masih memiliki pengajuan PIN yang sedang menunggu konfirmasi Keuangan.',
      })
    }

    // Jika sebelumnya sudah punya PIN, bekukan sementara sampai Keuangan mengonfirmasi PIN baru
    const currentPin = memoryStore.studentPins.get(student.id)
    if (currentPin) {
      currentPin.isLocked = true
    }

    const kind = currentPin ? ('RESET' as const) : ('AKTIVASI_SANTRI' as const)
    const pendingPinHmac = hashStudentPin(student.id, pin)
    const finalReason =
      reason && reason.trim().length >= 3
        ? reason.trim()
        : kind === 'AKTIVASI_SANTRI'
          ? 'Aktivasi PIN awal (diinput mandiri oleh santri via HP Ustadz)'
          : 'Pengajuan PIN baru (diinput mandiri oleh santri via HP Ustadz)'

    const reqRecord = {
      id: `prr_${crypto.randomUUID()}`,
      studentId: student.id,
      kind,
      pendingPinHmac,
      reason: finalReason,
      status: 'MENUNGGU' as const,
      requestedByUserId: ctx.user.id,
      confirmedByUserId: null,
      rejectionReason: null,
      notifiedAckByRequester: false,
      createdAt: new Date().toISOString(),
      decidedAt: null,
    }
    memoryStore.pinResetRequests.set(reqRecord.id, reqRecord)

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'PIN_STUDENT_ACTIVATION_REQUESTED',
      targetType: 'PIN_RESET_REQUEST',
      targetId: reqRecord.id,
      terminal: getClientTerminal(req),
      reason: finalReason,
      metadataJson: { studentId: student.id, studentNis: student.nis, kind },
    })

    return {
      request: {
        ...reqRecord,
        pendingPinHmac: undefined,
        hasStudentInputPin: true,
      },
    }
  })

  // Tandai notifikasi hasil konfirmasi Keuangan sudah dibaca oleh Ustadz/pemohon
  api.post('/pins/notifications/ack', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['WALI_KELAS', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    let acked = 0
    for (const r of memoryStore.pinResetRequests.values()) {
      if (
        r.requestedByUserId === ctx.user.id &&
        (r.status === 'DISETUJUI' || r.status === 'DITOLAK') &&
        !r.notifiedAckByRequester
      ) {
        r.notifiedAckByRequester = true
        acked += 1
      }
    }
    return { acked }
  })

  // Terbitkan PIN awal (opsi cadangan langsung di loket keuangan)
  api.post('/pins/issue', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN'])
    if (!ctx) return

    const parsed = issuePinSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'ID santri wajib diisi' })
    }

    const student = memoryStore.students.get(parsed.data.studentId)
    if (!student) return reply.code(404).send({ error: 'Santri tidak ditemukan' })
    if (student.status !== 'AKTIF') {
      return reply.code(400).send({ error: `Santri berstatus ${student.status}, tidak bisa terbitkan PIN` })
    }

    const allowed = getAllowedClassIdsForUser(ctx.user)
    if (allowed !== null && !allowed.has(student.classId)) {
      return reply.code(403).send({ error: 'Staf keuangan hanya dapat menerbitkan PIN kelas tugasnya' })
    }

    if (memoryStore.studentPins.has(student.id)) {
      return reply.code(409).send({
        error: 'Santri sudah memiliki PIN awal. Gunakan alur reset / pengajuan PIN baru dua orang.',
      })
    }

    const rawPin = generateStrongStudentPin(student.nis)
    const now = new Date().toISOString()
    memoryStore.studentPins.set(student.id, {
      studentId: student.id,
      pinHmac: hashStudentPin(student.id, rawPin),
      failedAttempts: 0,
      isLocked: false,
      resetCount: 0,
      issuedByUserId: ctx.user.id,
      lastChangedAt: now,
      createdAt: now,
    })

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'PIN_INITIAL_ISSUED',
      targetType: 'STUDENT_PIN',
      targetId: student.id,
      terminal: getClientTerminal(req),
      reason: 'Penerbitan PIN 4-digit awal di loket keuangan',
      metadataJson: { studentNis: student.nis },
    })

    return {
      studentId: student.id,
      studentName: student.fullName,
      studentNis: student.nis,
      oneTimePlaintextPin: rawPin,
    }
  })

  // Langkah 1 Reset PIN (tanpa input santri, generate acak oleh staf): Wali Kelas (atau Admin) mengajukan reset & membekukan PIN lama
  api.post('/pins/reset-requests', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['WALI_KELAS', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const parsed = requestPinResetSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Santri dan alasan reset minimal 5 karakter wajib diisi' })
    }

    const student = memoryStore.students.get(parsed.data.studentId)
    if (!student) return reply.code(404).send({ error: 'Santri tidak ditemukan' })
    if (student.status !== 'AKTIF') {
      return reply.code(400).send({ error: `Santri berstatus ${student.status}` })
    }

    const allowed = getAllowedClassIdsForUser(ctx.user)
    if (allowed !== null && !allowed.has(student.classId)) {
      return reply.code(403).send({ error: 'Wali kelas hanya dapat mengajukan reset untuk kelasnya sendiri' })
    }

    const existingPending = Array.from(memoryStore.pinResetRequests.values()).find(
      (r) => r.studentId === student.id && r.status === 'MENUNGGU',
    )
    if (existingPending) {
      return reply.code(409).send({ error: 'Masih ada permintaan PIN yang menunggu konfirmasi' })
    }

    const currentPin = memoryStore.studentPins.get(student.id)
    if (currentPin) {
      currentPin.isLocked = true
    }

    const reqRecord = {
      id: `prr_${crypto.randomUUID()}`,
      studentId: student.id,
      kind: 'RESET' as const,
      pendingPinHmac: null,
      reason: parsed.data.reason,
      status: 'MENUNGGU' as const,
      requestedByUserId: ctx.user.id,
      confirmedByUserId: null,
      rejectionReason: null,
      notifiedAckByRequester: false,
      createdAt: new Date().toISOString(),
      decidedAt: null,
    }
    memoryStore.pinResetRequests.set(reqRecord.id, reqRecord)

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'PIN_RESET_REQUESTED',
      targetType: 'PIN_RESET_REQUEST',
      targetId: reqRecord.id,
      terminal: getClientTerminal(req),
      reason: parsed.data.reason,
      metadataJson: { studentId: student.id, studentNis: student.nis, oldPinFrozen: Boolean(currentPin) },
    })

    return { resetRequest: reqRecord }
  })

  // Langkah 2: Staf Keuangan (atau Admin lain) memverifikasi & mengaktifkan PIN santri
  api.post('/pins/reset-requests/:id/confirm', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['STAF_KEUANGAN', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const reqRecord = memoryStore.pinResetRequests.get(id)
    if (!reqRecord) return reply.code(404).send({ error: 'Pengajuan PIN tidak ditemukan' })
    if (reqRecord.status !== 'MENUNGGU') {
      return reply.code(409).send({ error: `Pengajuan sudah berstatus ${reqRecord.status}` })
    }

    if (reqRecord.requestedByUserId === ctx.user.id) {
      return reply.code(403).send({
        error: 'Aktivasi/Reset PIN wajib diverifikasi oleh dua orang berbeda (pemohon tidak boleh mengonfirmasi sendiri)',
      })
    }

    const student = memoryStore.students.get(reqRecord.studentId)
    if (!student) return reply.code(404).send({ error: 'Santri tidak ditemukan' })

    const allowed = getAllowedClassIdsForUser(ctx.user)
    if (allowed !== null && !allowed.has(student.classId)) {
      return reply.code(403).send({ error: 'Staf keuangan hanya dapat mengonfirmasi kelas tugasnya' })
    }

    const now = new Date().toISOString()
    const existingPin = memoryStore.studentPins.get(student.id)

    let oneTimePlaintextPin: string | null = null
    let finalHmac: string
    if (reqRecord.pendingPinHmac) {
      // PIN sudah diinput langsung oleh santri via HP Ustadz — aktifkan hash tersebut tanpa menampilkan plaintext
      finalHmac = reqRecord.pendingPinHmac
    } else {
      oneTimePlaintextPin = generateStrongStudentPin(student.nis)
      finalHmac = hashStudentPin(student.id, oneTimePlaintextPin)
    }

    memoryStore.studentPins.set(student.id, {
      studentId: student.id,
      pinHmac: finalHmac,
      failedAttempts: 0,
      isLocked: false,
      resetCount:
        reqRecord.kind === 'AKTIVASI_SANTRI' ? existingPin?.resetCount ?? 0 : (existingPin?.resetCount ?? 0) + 1,
      issuedByUserId: existingPin?.issuedByUserId ?? ctx.user.id,
      lastChangedAt: now,
      createdAt: existingPin?.createdAt ?? now,
    })

    reqRecord.status = 'DISETUJUI'
    reqRecord.confirmedByUserId = ctx.user.id
    reqRecord.decidedAt = now
    reqRecord.notifiedAckByRequester = false

    enqueueWhatsappMessage(memoryStore, {
      studentId: student.id,
      eventType: reqRecord.kind === 'AKTIVASI_SANTRI' ? 'PIN_SANTRI_AKTIF' : 'PIN_SANTRI_DIRESET',
      messageText: `[Pondok TRX] Assalamu'alaikum, PIN transaksi dompet ananda ${student.fullName} telah dikonfirmasi aktif oleh Staf Keuangan (${ctx.user.fullName}) dan siap dipakai berbelanja di UMKM pondok.`,
    })

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action:
        reqRecord.kind === 'AKTIVASI_SANTRI' ? 'PIN_STUDENT_ACTIVATION_CONFIRMED' : 'PIN_RESET_CONFIRMED',
      targetType: 'PIN_RESET_REQUEST',
      targetId: reqRecord.id,
      terminal: getClientTerminal(req),
      reason: reqRecord.reason,
      metadataJson: {
        studentId: student.id,
        studentNis: student.nis,
        kind: reqRecord.kind,
        activatedFromStudentInput: Boolean(reqRecord.pendingPinHmac),
      },
    })

    return {
      resetRequest: {
        ...reqRecord,
        pendingPinHmac: undefined,
      },
      studentName: student.fullName,
      studentNis: student.nis,
      oneTimePlaintextPin,
      activatedFromStudentInput: Boolean(reqRecord.pendingPinHmac),
    }
  })

  api.post('/pins/reset-requests/:id/reject', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['STAF_KEUANGAN', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const reqRecord = memoryStore.pinResetRequests.get(id)
    if (!reqRecord) return reply.code(404).send({ error: 'Pengajuan PIN tidak ditemukan' })
    if (reqRecord.status !== 'MENUNGGU') {
      return reply.code(409).send({ error: `Pengajuan sudah berstatus ${reqRecord.status}` })
    }

    const parsed = rejectPinResetSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Alasan penolakan wajib diisi' })
    }

    reqRecord.status = 'DITOLAK'
    reqRecord.confirmedByUserId = ctx.user.id
    reqRecord.rejectionReason = parsed.data.reason
    reqRecord.decidedAt = new Date().toISOString()
    reqRecord.notifiedAckByRequester = false

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'PIN_RESET_REJECTED',
      targetType: 'PIN_RESET_REQUEST',
      targetId: reqRecord.id,
      terminal: getClientTerminal(req),
      reason: parsed.data.reason,
      metadataJson: { studentId: reqRecord.studentId, kind: reqRecord.kind },
    })

    return {
      resetRequest: {
        ...reqRecord,
        pendingPinHmac: undefined,
      },
    }
  })
}
