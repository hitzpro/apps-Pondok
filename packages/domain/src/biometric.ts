import crypto from 'node:crypto'
import type {
  BiometricChallengeRecord,
  InMemoryPondokStore,
  StudentBiometricRecord,
} from '@pondok/db'

const RUNTIME_BIOMETRIC_PEPPER = crypto.randomBytes(32).toString('hex')
const CHALLENGE_TTL_MS = 90 * 1000

function getBiometricPepper(): string {
  const bio = process.env.BIOMETRIC_PEPPER?.trim()
  if (bio) return bio
  const pin = process.env.PIN_PEPPER?.trim()
  if (pin) return pin
  return RUNTIME_BIOMETRIC_PEPPER
}

export function hashBiometricSecret(
  studentId: string,
  credentialId: string,
  tokenSecret: string,
): string {
  return crypto
    .createHmac('sha256', getBiometricPepper())
    .update(`${studentId}:${credentialId}:${tokenSecret}`)
    .digest('hex')
}

export function verifyBiometricTokenSecret(
  studentId: string,
  credentialId: string,
  tokenSecret: string,
  expectedHmac: string,
): boolean {
  const actual = Buffer.from(hashBiometricSecret(studentId, credentialId, tokenSecret), 'hex')
  const expected = Buffer.from(expectedHmac, 'hex')
  if (actual.length !== expected.length) return false
  return crypto.timingSafeEqual(actual, expected)
}

export function isValidSpkiPublicKeyBase64(spkiBase64: string): boolean {
  try {
    const der = Buffer.from(spkiBase64, 'base64')
    if (der.length < 32) return false
    crypto.createPublicKey({ key: der, format: 'der', type: 'spki' })
    return true
  } catch {
    return false
  }
}

export function issueBiometricChallenge(
  store: InMemoryPondokStore,
  terminalId: string,
  studentId: string,
  nowMs: number = Date.now(),
): BiometricChallengeRecord {
  // Bersihkan challenge yang sudah kedaluwarsa agar map tidak menumpuk
  for (const [id, ch] of store.biometricChallenges.entries()) {
    if (ch.used || new Date(ch.expiresAt).getTime() <= nowMs) {
      store.biometricChallenges.delete(id)
    }
  }
  const challenge: BiometricChallengeRecord = {
    id: `bioch_${crypto.randomUUID()}`,
    terminalId,
    studentId,
    challenge: crypto.randomBytes(32).toString('base64url'),
    expiresAt: new Date(nowMs + CHALLENGE_TTL_MS).toISOString(),
    used: false,
  }
  store.biometricChallenges.set(challenge.id, challenge)
  return challenge
}

export function consumeBiometricChallenge(
  store: InMemoryPondokStore,
  challengeId: string,
  terminalId: string,
  studentId: string,
  nowMs: number = Date.now(),
): BiometricChallengeRecord {
  const rec = store.biometricChallenges.get(challengeId)
  if (!rec) {
    throw new Error('Sesi verifikasi biometrik tidak ditemukan atau sudah kedaluwarsa')
  }
  if (rec.used) {
    throw new Error('Tantangan biometrik sudah pernah dipakai, silakan ulangi pindai')
  }
  if (rec.terminalId !== terminalId || rec.studentId !== studentId) {
    throw new Error('Tantangan biometrik tidak cocok dengan santri atau terminal aktif')
  }
  if (new Date(rec.expiresAt).getTime() <= nowMs) {
    rec.used = true
    throw new Error('Waktu tunggu verifikasi biometrik habis (maksimal 90 detik). Ulangi pindai.')
  }
  rec.used = true
  return rec
}

export function verifyWebAuthnAssertionSignature(input: {
  expectedChallenge: string
  publicKeySpkiBase64: string
  clientDataJsonBase64: string
  authenticatorDataBase64: string
  signatureBase64: string
}): boolean {
  try {
    const clientDataBuf = Buffer.from(input.clientDataJsonBase64, 'base64url')
    const clientData = JSON.parse(clientDataBuf.toString('utf8')) as {
      type?: string
      challenge?: string
    }
    if (clientData.type !== 'webauthn.get') return false
    if (clientData.challenge !== input.expectedChallenge) return false

    const authDataBuf = Buffer.from(input.authenticatorDataBase64, 'base64url')
    if (authDataBuf.length < 37) return false
    // Bit 0 (UP - User Present) wajib menyala
    const flags = authDataBuf[32] ?? 0
    if ((flags & 0x01) === 0) return false

    const clientDataHash = crypto.createHash('sha256').update(clientDataBuf).digest()
    const signedPayload = Buffer.concat([authDataBuf, clientDataHash])

    const pubKey = crypto.createPublicKey({
      key: Buffer.from(input.publicKeySpkiBase64, 'base64'),
      format: 'der',
      type: 'spki',
    })
    const sigBuf = Buffer.from(input.signatureBase64, 'base64url')
    return crypto.verify('sha256', signedPayload, pubKey, sigBuf)
  } catch {
    return false
  }
}

export function verifyStudentBiometricCredential(
  store: InMemoryPondokStore,
  input: {
    terminalId: string
    studentId: string
    challengeId: string
    credentialId: string
    tokenSecret?: string
    clientDataJsonBase64?: string
    authenticatorDataBase64?: string
    signatureBase64?: string
  },
): { biometric: StudentBiometricRecord } {
  const challenge = consumeBiometricChallenge(
    store,
    input.challengeId,
    input.terminalId,
    input.studentId,
  )

  const biometric = Array.from(store.studentBiometrics.values()).find(
    (b) =>
      b.studentId === input.studentId &&
      b.credentialId === input.credentialId &&
      b.status === 'AKTIF',
  )

  if (!biometric) {
    throw new Error(
      'Biometrik atau kartu NFC tidak terdaftar aktif untuk santri ini. Silakan pakai PIN 4-Digit.',
    )
  }
  if (biometric.isLocked) {
    throw new Error(
      'Biometrik santri dibekukan sementara karena gagal 3x. Gunakan PIN 4-Digit untuk bertransaksi.',
    )
  }

  let verified = false
  if (biometric.method === 'WEBAUTHN_PASSKEY') {
    if (
      biometric.publicKeySpkiBase64 &&
      input.clientDataJsonBase64 &&
      input.authenticatorDataBase64 &&
      input.signatureBase64
    ) {
      verified = verifyWebAuthnAssertionSignature({
        expectedChallenge: challenge.challenge,
        publicKeySpkiBase64: biometric.publicKeySpkiBase64,
        clientDataJsonBase64: input.clientDataJsonBase64,
        authenticatorDataBase64: input.authenticatorDataBase64,
        signatureBase64: input.signatureBase64,
      })
    }
  } else if (biometric.credentialHmac && input.tokenSecret) {
    verified = verifyBiometricTokenSecret(
      biometric.studentId,
      biometric.credentialId,
      input.tokenSecret,
      biometric.credentialHmac,
    )
  }

  if (!verified) {
    biometric.failedAttempts += 1
    if (biometric.failedAttempts >= 3) {
      biometric.isLocked = true
      throw new Error(
        'Verifikasi biometrik gagal 3 kali — dialihkan sementara. Gunakan PIN 4-Digit.',
      )
    }
    throw new Error(
      `Biometrik tidak cocok (percobaan gagal ${biometric.failedAttempts}/3). Coba lagi atau pakai PIN 4-Digit.`,
    )
  }

  biometric.failedAttempts = 0
  biometric.lastUsedAt = new Date().toISOString()
  return { biometric }
}
