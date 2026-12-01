import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { memoryStore } from '@pondok/db'
import {
  buildTotpUri,
  createSessionToken,
  generateTotpSecret,
  hashPassword,
  verifyPassword,
  verifyTotpCode,
} from '@pondok/domain'
import {
  bootstrapAdminSchema,
  createUserSchema,
  loginSchema,
  ROLES_REQUIRING_2FA,
  updateUserAssignmentsSchema,
  verifyTotpSchema,
} from '@pondok/shared'
import {
  clearSessionCookie,
  getClientTerminal,
  isTotpRequiredInRuntime,
  requireAuth,
  requireRoles,
  resolveSession,
  setSessionCookie,
  toPublicUser,
} from '../plugins/auth'

const MAX_FAILED_ATTEMPTS = 5
const LOCKOUT_MS = 15 * 60 * 1000
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000
const RATE_LIMIT_MAX_ATTEMPTS = 20

function checkIpRateLimit(ip: string): boolean {
  const now = Date.now()
  const entry = memoryStore.rateLimitMap.get(ip)
  if (!entry || entry.resetAt <= now) {
    memoryStore.rateLimitMap.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS })
    return true
  }
  entry.count += 1
  return entry.count <= RATE_LIMIT_MAX_ATTEMPTS
}

const SYSTEM_USER_IDS = new Set(['usr_system_bank_api'])

function hasHumanUsers(): boolean {
  return Array.from(memoryStore.users.values()).some((u) => !SYSTEM_USER_IDS.has(u.id))
}

export async function registerAuthRoutes(api: FastifyInstance) {
  api.get('/auth/status', async (req) => {
    const bootstrapped = hasHumanUsers()
    const ctx = resolveSession(req)
    const totpRequired = isTotpRequiredInRuntime()
    return {
      bootstrapped,
      totpRequired,
      user: ctx ? toPublicUser(ctx.user) : null,
      totpPending: ctx?.totpPending ?? false,
      totpSetup:
        ctx && ctx.totpPending && ctx.user.totpSecret
          ? {
              secret: ctx.user.totpSecret,
              otpauthUri: buildTotpUri(ctx.user.totpSecret, ctx.user.username),
            }
          : null,
    }
  })

  // First-run admin claim: only active when no human users exist yet
  api.post('/auth/bootstrap', async (req, reply) => {
    if (hasHumanUsers()) {
      return reply.code(409).send({ error: 'Akun admin awal sudah diklaim' })
    }

    const parsed = bootstrapAdminSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input tidak valid', details: parsed.error.flatten() })
    }

    const { username, fullName, password } = parsed.data
    const totpSecret = generateTotpSecret()
    const userId = `usr_${crypto.randomUUID()}`
    const now = new Date().toISOString()

    const user = {
      id: userId,
      username,
      fullName,
      role: 'ADMIN_KEUANGAN' as const,
      passwordHash: hashPassword(password),
      totpSecret,
      totpEnabled: false,
      assignedClassIds: [],
      isActive: true,
      failedLoginAttempts: 0,
      lockedUntil: null,
      createdAt: now,
    }

    memoryStore.users.set(user.id, user)

    const { rawToken, tokenHash } = createSessionToken()
    const sessionId = `ses_${crypto.randomUUID()}`
    memoryStore.sessions.set(sessionId, {
      id: sessionId,
      userId: user.id,
      tokenHash,
      expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
      createdAt: now,
    })

    memoryStore.appendAudit({
      actorUserId: user.id,
      actorUsername: user.username,
      actorRole: user.role,
      action: 'BOOTSTRAP_ADMIN',
      targetType: 'USER',
      targetId: user.id,
      terminal: getClientTerminal(req),
      reason: 'Klaim akun admin keuangan pertama',
      metadataJson: {},
    })

    setSessionCookie(req, reply, rawToken)
    const totpPending = isTotpRequiredInRuntime()
    return {
      user: toPublicUser(user),
      totpPending,
      totpSetup: {
        secret: totpSecret,
        otpauthUri: buildTotpUri(totpSecret, user.username),
      },
    }
  })

  api.post('/auth/login', async (req, reply) => {
    const terminal = getClientTerminal(req)
    if (!checkIpRateLimit(terminal)) {
      return reply.code(429).send({ error: 'Terlalu banyak percobaan login. Coba lagi nanti.' })
    }

    const parsed = loginSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Username dan password wajib diisi' })
    }

    const { username, password, totpCode } = parsed.data
    const user = Array.from(memoryStore.users.values()).find((u) => u.username === username)

    if (!user || !user.isActive) {
      memoryStore.appendAudit({
        actorUserId: user?.id ?? null,
        actorUsername: username,
        actorRole: user?.role ?? null,
        action: 'LOGIN_FAILED',
        targetType: 'USER',
        targetId: username,
        terminal,
        reason: 'Username tidak ditemukan atau nonaktif',
        metadataJson: {},
      })
      return reply.code(401).send({ error: 'Username atau password salah' })
    }

    if (user.lockedUntil && new Date(user.lockedUntil).getTime() > Date.now()) {
      return reply.code(423).send({
        error: 'Akun terkunci sementara karena percobaan login gagal berulang',
        lockedUntil: user.lockedUntil,
      })
    }

    if (!verifyPassword(password, user.passwordHash)) {
      user.failedLoginAttempts += 1
      if (user.failedLoginAttempts >= MAX_FAILED_ATTEMPTS) {
        user.lockedUntil = new Date(Date.now() + LOCKOUT_MS).toISOString()
        memoryStore.appendAudit({
          actorUserId: user.id,
          actorUsername: user.username,
          actorRole: user.role,
          action: 'ACCOUNT_LOCKED',
          targetType: 'USER',
          targetId: user.id,
          terminal,
          reason: `Terkunci 15 menit setelah ${MAX_FAILED_ATTEMPTS} kali gagal login`,
          metadataJson: {},
        })
      } else {
        memoryStore.appendAudit({
          actorUserId: user.id,
          actorUsername: user.username,
          actorRole: user.role,
          action: 'LOGIN_FAILED',
          targetType: 'USER',
          targetId: user.id,
          terminal,
          reason: 'Password salah',
          metadataJson: { attempts: user.failedLoginAttempts },
        })
      }
      return reply.code(401).send({ error: 'Username atau password salah' })
    }

    const totpRequired = isTotpRequiredInRuntime()
    if (totpRequired && ROLES_REQUIRING_2FA.has(user.role) && user.totpEnabled) {
      if (!totpCode || !user.totpSecret || !verifyTotpCode(user.totpSecret, totpCode)) {
        memoryStore.appendAudit({
          actorUserId: user.id,
          actorUsername: user.username,
          actorRole: user.role,
          action: 'LOGIN_2FA_FAILED',
          targetType: 'USER',
          targetId: user.id,
          terminal,
          reason: 'Kode TOTP 2FA wajib dan tidak valid',
          metadataJson: {},
        })
        return reply.code(401).send({
          error: 'Kode 2FA (TOTP 6 digit) wajib dan harus valid untuk peran ini',
          code: 'TOTP_REQUIRED',
        })
      }
    }

    user.failedLoginAttempts = 0
    user.lockedUntil = null

    if (ROLES_REQUIRING_2FA.has(user.role) && !user.totpSecret) {
      user.totpSecret = generateTotpSecret()
    }

    const { rawToken, tokenHash } = createSessionToken()
    const sessionId = `ses_${crypto.randomUUID()}`
    const now = new Date().toISOString()
    memoryStore.sessions.set(sessionId, {
      id: sessionId,
      userId: user.id,
      tokenHash,
      expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
      createdAt: now,
    })

    const totpPending = totpRequired && ROLES_REQUIRING_2FA.has(user.role) && !user.totpEnabled

    memoryStore.appendAudit({
      actorUserId: user.id,
      actorUsername: user.username,
      actorRole: user.role,
      action: 'LOGIN_SUCCESS',
      targetType: 'USER',
      targetId: user.id,
      terminal,
      reason: totpPending ? 'Login berhasil (menunggu aktivasi 2FA)' : 'Login berhasil',
      metadataJson: {},
    })

    setSessionCookie(req, reply, rawToken)
    return {
      user: toPublicUser(user),
      totpPending,
      totpSetup:
        totpPending && user.totpSecret
          ? {
              secret: user.totpSecret,
              otpauthUri: buildTotpUri(user.totpSecret, user.username),
            }
          : null,
    }
  })

  api.post('/auth/totp/enable', async (req, reply) => {
    const ctx = await requireAuth(req, reply, { allowTotpPending: true })
    if (!ctx) return

    const parsed = verifyTotpSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Kode TOTP harus 6 digit angka' })
    }

    if (!ctx.user.totpSecret) {
      ctx.user.totpSecret = generateTotpSecret()
    }

    if (!verifyTotpCode(ctx.user.totpSecret, parsed.data.code)) {
      return reply.code(400).send({ error: 'Kode TOTP tidak cocok. Periksa jam perangkat / kode Anda.' })
    }

    ctx.user.totpEnabled = true
    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'TOTP_ENABLED',
      targetType: 'USER',
      targetId: ctx.user.id,
      terminal: getClientTerminal(req),
      reason: 'Aktivasi 2FA TOTP berhasil',
      metadataJson: {},
    })

    return { user: toPublicUser(ctx.user), totpPending: false }
  })

  api.post('/auth/logout', async (req, reply) => {
    const ctx = resolveSession(req)
    if (ctx) {
      memoryStore.sessions.delete(ctx.sessionId)
      memoryStore.appendAudit({
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        actorRole: ctx.user.role,
        action: 'LOGOUT',
        targetType: 'USER',
        targetId: ctx.user.id,
        terminal: getClientTerminal(req),
        reason: null,
        metadataJson: {},
      })
    }
    clearSessionCookie(req, reply)
    return { status: 'ok' }
  })

  api.get('/users', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN', 'PIMPINAN', 'OPERATOR_TEKNIS'])
    if (!ctx) return
    return {
      users: Array.from(memoryStore.users.values())
        .filter((u) => !SYSTEM_USER_IDS.has(u.id))
        .map(toPublicUser),
    }
  })

  api.post('/users', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN'])
    if (!ctx) return

    const parsed = createUserSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Data pengguna tidak valid', details: parsed.error.flatten() })
    }

    const { username, fullName, role, password, assignedClassIds, guardianId } = parsed.data
    const duplicate = Array.from(memoryStore.users.values()).some((u) => u.username === username)
    if (duplicate) {
      return reply.code(409).send({ error: `Username ${username} sudah dipakai` })
    }

    if (role === 'WALI_SANTRI') {
      if (!guardianId || !memoryStore.guardians.has(guardianId)) {
        return reply
          .code(400)
          .send({ error: 'Akun WALI_SANTRI wajib ditautkan ke data Wali Murid yang valid' })
      }
    }

    const totpSecret = ROLES_REQUIRING_2FA.has(role) ? generateTotpSecret() : null
    const user = {
      id: `usr_${crypto.randomUUID()}`,
      username,
      fullName,
      role,
      passwordHash: hashPassword(password),
      totpSecret,
      totpEnabled: false,
      assignedClassIds,
      guardianId: role === 'WALI_SANTRI' ? (guardianId ?? null) : null,
      isActive: true,
      failedLoginAttempts: 0,
      lockedUntil: null,
      createdAt: new Date().toISOString(),
    }

    memoryStore.users.set(user.id, user)
    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'CREATE_USER',
      targetType: 'USER',
      targetId: user.id,
      terminal: getClientTerminal(req),
      reason: `Buat akun peran ${role}`,
      metadataJson: { username, role, guardianId: user.guardianId },
    })

    return {
      user: toPublicUser(user),
      totpSetup: totpSecret
        ? { secret: totpSecret, otpauthUri: buildTotpUri(totpSecret, username) }
        : null,
    }
  })

  api.patch('/users/:id/assignments', async (req, reply) => {
    const ctx = await requireRoles(req, reply, ['ADMIN_KEUANGAN'])
    if (!ctx) return

    const { id } = req.params as { id: string }
    const target = memoryStore.users.get(id)
    if (!target) return reply.code(404).send({ error: 'Pengguna tidak ditemukan' })

    const parsed = updateUserAssignmentsSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Input penugasan tidak valid' })
    }

    target.assignedClassIds = parsed.data.assignedClassIds
    if (parsed.data.guardianId !== undefined) {
      if (parsed.data.guardianId && !memoryStore.guardians.has(parsed.data.guardianId)) {
        return reply.code(400).send({ error: 'Data Wali Murid tidak ditemukan' })
      }
      target.guardianId = parsed.data.guardianId
    }
    if (typeof parsed.data.isActive === 'boolean') {
      target.isActive = parsed.data.isActive
      if (!target.isActive) {
        for (const [sid, s] of memoryStore.sessions.entries()) {
          if (s.userId === target.id) memoryStore.sessions.delete(sid)
        }
      }
    }

    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'UPDATE_USER_ASSIGNMENT',
      targetType: 'USER',
      targetId: target.id,
      terminal: getClientTerminal(req),
      reason: 'Pembaruan penugasan kelas / status aktif',
      metadataJson: {
        assignedClassIds: target.assignedClassIds,
        guardianId: target.guardianId ?? null,
        isActive: target.isActive,
      },
    })

    return { user: toPublicUser(target) }
  })
}
