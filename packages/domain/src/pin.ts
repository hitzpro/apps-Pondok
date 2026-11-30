import crypto from 'node:crypto'

const RUNTIME_PIN_PEPPER = crypto.randomBytes(32).toString('hex')

function getPinPepper(): string {
  const configured = process.env.PIN_PEPPER?.trim()
  return configured && configured.length > 0 ? configured : RUNTIME_PIN_PEPPER
}

const COMMON_WEAK_PINS = new Set([
  '0000',
  '1111',
  '2222',
  '3333',
  '4444',
  '5555',
  '6666',
  '7777',
  '8888',
  '9999',
  '0123',
  '1234',
  '2345',
  '3456',
  '4567',
  '5678',
  '6789',
  '9876',
  '8765',
  '7654',
  '6543',
  '5432',
  '4321',
  '3210',
  '2580',
  '0852',
  '1945',
  '2025',
  '2026',
])

export function isWeakStudentPin(pin: string, nis?: string): boolean {
  if (!/^\d{4}$/.test(pin)) return true
  if (COMMON_WEAK_PINS.has(pin)) return true

  const digits = pin.split('').map(Number)
  const [a, b, c, d] = digits as [number, number, number, number]

  // Semua angka sama atau pola pasangan berulang (1212, 1122, 1221)
  if (a === b && b === c && c === d) return true
  if (a === c && b === d) return true
  if (a === b && c === d) return true
  if (a === d && b === c) return true

  // Urutan naik atau turun berurutan (misal 1234 atau 4321)
  if (b - a === 1 && c - b === 1 && d - c === 1) return true
  if (a - b === 1 && b - c === 1 && c - d === 1) return true

  // Hindari sama dengan 4 digit terakhir NIS santri
  if (nis) {
    const cleanNis = nis.replace(/\D/g, '')
    if (cleanNis.length >= 4 && cleanNis.slice(-4) === pin) return true
  }

  return false
}

export function generateStrongStudentPin(nis?: string): string {
  for (let attempt = 0; attempt < 100; attempt++) {
    const candidate = crypto.randomInt(0, 10_000).toString().padStart(4, '0')
    if (!isWeakStudentPin(candidate, nis)) {
      return candidate
    }
  }
  throw new Error('Gagal menghasilkan PIN acak yang kuat')
}

export function hashStudentPin(studentId: string, rawPin: string): string {
  return crypto
    .createHmac('sha256', getPinPepper())
    .update(`${studentId}:${rawPin}`)
    .digest('hex')
}

export function verifyStudentPin(studentId: string, rawPin: string, storedHmac: string): boolean {
  const candidate = Buffer.from(hashStudentPin(studentId, rawPin), 'hex')
  const expected = Buffer.from(storedHmac, 'hex')
  if (candidate.length !== expected.length) return false
  return crypto.timingSafeEqual(candidate, expected)
}
