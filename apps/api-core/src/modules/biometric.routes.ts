import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { memoryStore } from '@pondok/db'
import {
  enqueueWhatsappMessage,
  hashBiometricSecret,
  isValidSpkiPublicKeyBase64,
} from '@pondok/domain'
import {
  enrollBiometricRequestSchema,
  rejectBiometricRequestSchema,
} from '@pondok/shared'
import {
  getAllowedClassIdsForUser,
  getClientTerminal,
  requireRoles,
} from '../plugins/auth'

export async function registerBiometricRoutes(api: FastifyInstance) {
  api.get('/biometrics', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'WALI_KELAS',
      'PIMPINAN',
    ])
    if (!ctx) return

    const allowed = getAllowedClassIdsForUser(ctx.user)

    const credentials = Array.from(memoryStore.studentBiometrics.values())
      .filter((b) => {
        if (allowed === null) return true
        const stu = memoryStore.students.get(b.studentId)
        return stu ? allowed.has(stu.classId) : false
      })
      .reverse()
      .map((b) => {
        const stu = memoryStore.students.get(b.studentId)
        const cls = stu ? memoryStore.classes.get(stu.classId) : null
        const enroller = memoryStore.users.get(b.enrolledByUserId)
        const confirmer = memoryStore.users.get(b.confirmedByUserId)
        return {
          id: b.id,
          studentId: b.studentId,
          studentName: stu?.fullName ?? '-',
          studentNis: stu?.nis ?? '-',
          className: cls?.name ?? '-',
          method: b.method,
          label: b.label,
          credentialId: b.credentialId,
          failedAttempts: b.failedAttempts,
          isLocked: b.isLocked,
          status: b.status,
          enrolledByName: enroller?.fullName ?? b.enrolledByUserId,
          confirmedByName: confirmer?.fullName ?? b.confirmedByUserId,
          lastUsedAt: b.lastUsedAt,
          createdAt: b.createdAt,
        }
      })

    const enrollRequests = Array.from(memoryStore.biometricEnrollRequests.values())
      .filter((r) => {
        if (allowed === null) return true
        const stu = memoryStore.students.get(r.studentId)
        return stu ? allowed.has(stu.classId) : false
      })
      .reverse()
      .map((r) => {
        const stu = memoryStore.students.get(r.studentId)
        const cls = stu ? memoryStore.classes.get(stu.classId) : null
        const requester = memoryStore.users.get(r.requestedByUserId)
        const confirmer = r.confirmedByUserId ? memoryStore.users.get(r.confirmedByUserId) : null
        return {
          id: r.id,
          studentId: r.studentId,
          studentName: stu?.fullName ?? '-',
          studentNis: stu?.nis ?? '-',
          studentPhotoUrl: stu?.photoUrl ?? '',
          className: cls?.name ?? '-',
          method: r.method,
          label: r.label,
          credentialId: r.credentialId,
          note: r.note,
          status: r.status,
          requestedByUserId: r.requestedByUserId,
          requestedByName: requester?.fullName ?? r.requestedByUserId,
          confirmedByName: confirmer?.fullName ?? null,
          rejectionReason: r.rejectionReason,
          createdAt: r.createdAt,
          decidedAt: r.decidedAt,
        }
      })

    return { credentials, enrollRequests }
  })

  // Langkah 1 Pendaftaran Biometrik / Kartu NFC (Wali Kelas atau Admin)
  api.post('/biometrics/enroll-requests', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['WALI_KELAS', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const parsed = enrollBiometricRequestSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Data pendaftaran biometrik tidak valid',
      })
    }

    const { studentId, method, label, credentialId, tokenSecret, publicKeySpkiBase64, note } =
      parsed.data

    const student = memoryStore.students.get(studentId)
    if (!student) return reply.code(404).send({ error: 'Santri tidak ditemukan' })
    if (student.status !== 'AKTIF') {
      return reply.code(400).send({ error: `Santri berstatus ${student.status}, pendaftaran ditolak` })
    }

    const allowed = getAllowedClassIdsForUser(ctx.user)
    if (allowed !== null && !allowed.has(student.classId)) {
      return reply.code(403).send({ error: 'Wali kelas hanya dapat mendaftarkan santri kelas tugasnya' })
    }

    const dupActive = Array.from(memoryStore.studentBiometrics.values()).find(
      (b) => b.credentialId === credentialId && b.status === 'AKTIF',
    )
    if (dupActive) {
      return reply.code(409).send({
        error: 'ID kredensial biometrik / kartu NFC ini sudah terpasang aktif pada santri',
      })
    }

    let pendingCredentialHmac: string | null = null
    let validatedSpki: string | null = null

    if (method === 'WEBAUTHN_PASSKEY') {
      if (!publicKeySpkiBase64 || !isValidSpkiPublicKeyBase64(publicKeySpkiBase64)) {
        return reply.code(400).send({
          error: 'Kunci publik Passkey (SPKI ECDSA P-256) tidak valid',
        })
      }
      validatedSpki = publicKeySpkiBase64
    } else {
      const secret = tokenSecret?.trim() || credentialId.trim()
      pendingCredentialHmac = hashBiometricSecret(student.id, credentialId, secret)
    }

    const rec = {
      id: `bioreq_${crypto.randomUUID()}`,
      studentId: student.id,
      method,
      label,
      credentialId,
      pendingCredentialHmac,
      publicKeySpkiBase64: validatedSpki,
      note: note?.trim() || null,
      status: 'MENUNGGU' as const,
      requestedByUserId: ctx.user.id,
      confirmedByUserId: null,
      rejectionReason: null,
      createdAt: new Date().toISOString(),
      decidedAt: null,
    }
    memoryStore.biometricEnrollRequests.set(rec.id, rec)

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'BIOMETRIC_ENROLL_REQUESTED',
      targetType: 'BIOMETRIC_REQUEST',
      targetId: rec.id,
      terminal: getClientTerminal(req),
      reason: `${method}: ${label}`,
      metadataJson: { studentId: student.id, studentNis: student.nis, method },
    })

    return {
      request: {
        ...rec,
        pendingCredentialHmac: undefined,
        publicKeySpkiBase64: undefined,
      },
    }
  })

  // Langkah 2 Konfirmasi Biometrik (wajib 2 orang berbeda)
  api.post('/biometrics/enroll-requests/:id/confirm', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['STAF_KEUANGAN', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const reqRecord = memoryStore.biometricEnrollRequests.get(id)
    if (!reqRecord) return reply.code(404).send({ error: 'Pengajuan biometrik tidak ditemukan' })
    if (reqRecord.status !== 'MENUNGGU') {
      return reply.code(409).send({ error: `Pengajuan sudah berstatus ${reqRecord.status}` })
    }
    if (reqRecord.requestedByUserId === ctx.user.id) {
      return reply.code(403).send({
        error: 'Aktivasi biometrik wajib dikonfirmasi oleh staf/admin kedua yang berbeda',
      })
    }

    const student = memoryStore.students.get(reqRecord.studentId)
    if (!student) return reply.code(404).send({ error: 'Santri tidak ditemukan' })

    const allowed = getAllowedClassIdsForUser(ctx.user)
    if (allowed !== null && !allowed.has(student.classId)) {
      return reply.code(403).send({ error: 'Staf keuangan hanya dapat mengonfirmasi kelas tugasnya' })
    }

    const now = new Date().toISOString()
    const bioRec = {
      id: `bio_${crypto.randomUUID()}`,
      studentId: student.id,
      method: reqRecord.method,
      label: reqRecord.label,
      credentialId: reqRecord.credentialId,
      credentialHmac: reqRecord.pendingCredentialHmac,
      publicKeySpkiBase64: reqRecord.publicKeySpkiBase64,
      failedAttempts: 0,
      isLocked: false,
      status: 'AKTIF' as const,
      enrolledByUserId: reqRecord.requestedByUserId,
      confirmedByUserId: ctx.user.id,
      lastUsedAt: null,
      createdAt: now,
    }
    memoryStore.studentBiometrics.set(bioRec.id, bioRec)

    reqRecord.status = 'DISETUJUI'
    reqRecord.confirmedByUserId = ctx.user.id
    reqRecord.decidedAt = now

    enqueueWhatsappMessage(memoryStore, {
      studentId: student.id,
      eventType: 'BIOMETRIK_AKTIF',
      messageText: `[Pondok TRX] Assalamu'alaikum, metode verifikasi ${reqRecord.method} (${reqRecord.label}) untuk ananda ${student.fullName} telah diaktifkan untuk transaksi kantin/UMKM.`,
    })

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'BIOMETRIC_ENROLL_CONFIRMED',
      targetType: 'STUDENT_BIOMETRIC',
      targetId: bioRec.id,
      terminal: getClientTerminal(req),
      reason: `Konfirmasi aktivasi ${reqRecord.method} (${reqRecord.label})`,
      metadataJson: { studentId: student.id, method: reqRecord.method },
    })

    return {
      credential: {
        id: bioRec.id,
        studentId: bioRec.studentId,
        method: bioRec.method,
        label: bioRec.label,
        status: bioRec.status,
      },
    }
  })

  api.post('/biometrics/enroll-requests/:id/reject', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['STAF_KEUANGAN', 'ADMIN_KEUANGAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const reqRecord = memoryStore.biometricEnrollRequests.get(id)
    if (!reqRecord) return reply.code(404).send({ error: 'Pengajuan biometrik tidak ditemukan' })
    if (reqRecord.status !== 'MENUNGGU') {
      return reply.code(409).send({ error: `Pengajuan sudah berstatus ${reqRecord.status}` })
    }

    const parsed = rejectBiometricRequestSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Alasan penolakan wajib diisi' })
    }

    reqRecord.status = 'DITOLAK'
    reqRecord.confirmedByUserId = ctx.user.id
    reqRecord.rejectionReason = parsed.data.reason
    reqRecord.decidedAt = new Date().toISOString()

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'BIOMETRIC_ENROLL_REJECTED',
      targetType: 'BIOMETRIC_REQUEST',
      targetId: reqRecord.id,
      terminal: getClientTerminal(req),
      reason: parsed.data.reason,
      metadataJson: { studentId: reqRecord.studentId },
    })

    return { request: { ...reqRecord, pendingCredentialHmac: undefined, publicKeySpkiBase64: undefined } }
  })

  // Nonaktifkan kredensial biometrik / kartu NFC yang hilang
  api.post('/biometrics/:id/revoke', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'STAF_KEUANGAN', 'WALI_KELAS'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const bioRec = memoryStore.studentBiometrics.get(id)
    if (!bioRec) return reply.code(404).send({ error: 'Data biometrik tidak ditemukan' })

    const stu = memoryStore.students.get(bioRec.studentId)
    const allowed = getAllowedClassIdsForUser(ctx.user)
    if (allowed !== null && stu && !allowed.has(stu.classId)) {
      return reply.code(403).send({ error: 'Tidak memiliki akses ke kelas santri ini' })
    }

    bioRec.status = 'NONAKTIF'
    bioRec.isLocked = true

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'BIOMETRIC_REVOKED',
      targetType: 'STUDENT_BIOMETRIC',
      targetId: bioRec.id,
      terminal: getClientTerminal(req),
      reason: `Nonaktifkan ${bioRec.method} (${bioRec.label})`,
      metadataJson: { studentId: bioRec.studentId },
    })

    return { ok: true, id: bioRec.id, status: bioRec.status }
  })
}
