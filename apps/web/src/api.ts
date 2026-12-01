import type { Role } from '@pondok/shared'

export interface PublicUser {
  id: string
  username: string
  fullName: string
  role: Role
  totpEnabled: boolean
  requires2fa: boolean
  assignedClassIds: string[]
  guardianId?: string | null
  isActive: boolean
  createdAt: string
}

export interface TotpSetupInfo {
  secret: string
  otpauthUri: string
}

export interface AuthStatusResponse {
  bootstrapped: boolean
  totpRequired?: boolean
  user: PublicUser | null
  totpPending: boolean
  totpSetup: TotpSetupInfo | null
}

export class ApiError extends Error {
  status: number
  code?: string
  constructor(message: string, status: number, code?: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers)
  headers.set('X-Requested-With', 'XMLHttpRequest')
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }

  const res = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  })

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    const msg = typeof data.error === 'string' ? data.error : `HTTP ${res.status}`
    const code = typeof data.code === 'string' ? data.code : undefined
    throw new ApiError(msg, res.status, code)
  }

  return data as T
}
