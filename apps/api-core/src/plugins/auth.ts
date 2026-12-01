import type { FastifyReply, FastifyRequest } from 'fastify'
import { memoryStore, type UserRecord } from '@pondok/db'
import { hashSessionToken } from '@pondok/domain'
import { ROLES_REQUIRING_2FA, type Role } from '@pondok/shared'

export const SESSION_COOKIE_NAME = 'pondok_sid'
export const DISPLAY_COOKIE_NAME = 'pondok_display_sid'

export function isTotpRequiredInRuntime(): boolean {
  const flag = process.env.ENABLE_TOTP_2FA?.trim().toLowerCase()
  if (flag === 'true' || flag === '1') return true
  if (flag === 'false' || flag === '0') return false
  return process.env.NODE_ENV === 'production'
}

export interface AuthContext {
  user: UserRecord
  sessionId: string
  totpPending: boolean
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext
  }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  if (!cookieHeader) return result
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=')
    if (eqIdx === -1) continue
    const key = part.slice(0, eqIdx).trim()
    const val = part.slice(eqIdx + 1).trim()
    if (key) result[key] = decodeURIComponent(val)
  }
  return result
}

function buildCookieString(req: FastifyRequest, name: string, value: string, maxAgeSeconds: number): string {
  const isHttps =
    req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https'
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`,
  ]
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned')
  } else {
    parts.push('SameSite=Lax')
  }
  return parts.join('; ')
}

export function setSessionCookie(req: FastifyRequest, reply: FastifyReply, rawToken: string) {
  reply.header('Set-Cookie', buildCookieString(req, SESSION_COOKIE_NAME, rawToken, 28800))
}

export function clearSessionCookie(req: FastifyRequest, reply: FastifyReply) {
  reply.header('Set-Cookie', buildCookieString(req, SESSION_COOKIE_NAME, '', 0))
}

export function setDisplayCookie(req: FastifyRequest, reply: FastifyReply, rawToken: string) {
  reply.header('Set-Cookie', buildCookieString(req, DISPLAY_COOKIE_NAME, rawToken, 43200))
}

export function clearDisplayCookie(req: FastifyRequest, reply: FastifyReply) {
  reply.header('Set-Cookie', buildCookieString(req, DISPLAY_COOKIE_NAME, '', 0))
}

export function extractDisplayToken(req: FastifyRequest): string | null {
  const cookies = parseCookies(req.headers.cookie)
  return cookies[DISPLAY_COOKIE_NAME] || null
}

export function getClientTerminal(req: FastifyRequest): string {
  const forwarded = req.headers['x-forwarded-for']
  const ip = typeof forwarded === 'string' ? forwarded.split(',')[0]?.trim() : req.ip
  return ip || 'local'
}

export function extractSessionToken(req: FastifyRequest): {
  token: string | null
  viaCookie: boolean
} {
  const authHeader = req.headers.authorization
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim()
    if (token) return { token, viaCookie: false }
  }
  const cookies = parseCookies(req.headers.cookie)
  const cookieToken = cookies[SESSION_COOKIE_NAME]
  if (cookieToken) return { token: cookieToken, viaCookie: true }
  return { token: null, viaCookie: false }
}

export function verifyCsrfForCookieMutation(req: FastifyRequest): boolean {
  const method = req.method.toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true

  if (req.headers['x-requested-with'] === 'XMLHttpRequest') return true

  const origin = req.headers.origin
  const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host
  if (origin && host) {
    try {
      const originHost = new URL(origin).host
      if (originHost === host) return true
    } catch {
      return false
    }
  }
  return false
}

export function resolveSession(req: FastifyRequest): AuthContext | null {
  const { token, viaCookie } = extractSessionToken(req)
  if (!token) return null

  if (viaCookie && !verifyCsrfForCookieMutation(req)) {
    return null
  }

  const tokenHash = hashSessionToken(token)
  const session = Array.from(memoryStore.sessions.values()).find(
    (s) => s.tokenHash === tokenHash,
  )
  if (!session) return null

  if (new Date(session.expiresAt).getTime() <= Date.now()) {
    memoryStore.sessions.delete(session.id)
    return null
  }

  const user = memoryStore.users.get(session.userId)
  if (!user || !user.isActive) return null

  const totpPending =
    isTotpRequiredInRuntime() && ROLES_REQUIRING_2FA.has(user.role) && !user.totpEnabled
  return { user, sessionId: session.id, totpPending }
}

export async function requireAuth(
  req: FastifyRequest,
  reply: FastifyReply,
  options?: { allowTotpPending?: boolean },
): Promise<AuthContext | null> {
  const ctx = resolveSession(req)
  if (!ctx) {
    reply.code(401).send({ error: 'Sesi tidak valid atau belum login' })
    return null
  }
  if (ctx.totpPending && !options?.allowTotpPending) {
    reply.code(403).send({
      error: 'Aktivasi 2FA (TOTP) wajib diselesaikan sebelum mengakses layanan ini',
      code: 'TOTP_SETUP_REQUIRED',
    })
    return null
  }
  req.auth = ctx
  return ctx
}

export async function requireRoles(
  req: FastifyRequest,
  reply: FastifyReply,
  allowedRoles: readonly Role[],
): Promise<AuthContext | null> {
  const ctx = await requireAuth(req, reply)
  if (!ctx) return null
  if (!allowedRoles.includes(ctx.user.role)) {
    memoryStore.appendAudit({
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      actorRole: ctx.user.role,
      action: 'ACCESS_DENIED',
      targetType: 'ROUTE',
      targetId: req.url,
      terminal: getClientTerminal(req),
      reason: `Peran ${ctx.user.role} tidak diizinkan mengakses ${req.method} ${req.url}`,
      metadataJson: {},
    })
    reply.code(403).send({ error: 'Akses ditolak: peran tidak memiliki wewenang' })
    return null
  }
  return ctx
}

export function getAllowedClassIdsForUser(user: UserRecord): Set<string> | null {
  if (user.role === 'ADMIN_KEUANGAN' || user.role === 'PIMPINAN') {
    return null // akses semua kelas
  }
  if (user.role === 'STAF_KEUANGAN') {
    return new Set(user.assignedClassIds)
  }
  if (user.role === 'WALI_KELAS') {
    const ids = new Set<string>(user.assignedClassIds)
    for (const cls of memoryStore.classes.values()) {
      if (cls.waliKelasUserId === user.id) {
        ids.add(cls.id)
      }
    }
    return ids
  }
  return new Set()
}

export function toPublicUser(user: UserRecord) {
  return {
    id: user.id,
    username: user.username,
    fullName: user.fullName,
    role: user.role,
    totpEnabled: user.totpEnabled,
    requires2fa: isTotpRequiredInRuntime() && ROLES_REQUIRING_2FA.has(user.role),
    assignedClassIds: user.assignedClassIds,
    guardianId: user.guardianId ?? null,
    isActive: user.isActive,
    createdAt: user.createdAt,
  }
}
