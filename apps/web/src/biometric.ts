export function isWebAuthnSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    Boolean(window.PublicKeyCredential) &&
    Boolean(navigator.credentials?.create) &&
    Boolean(navigator.credentials?.get)
  )
}

function bytesToBase64Url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let bin = ''
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!)
  }
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

function bytesToBase64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let bin = ''
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!)
  }
  return btoa(bin)
}

function base64UrlToUint8Array(b64Url: string): Uint8Array<ArrayBuffer> {
  const b64 = b64Url.replaceAll('-', '+').replaceAll('_', '/')
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4))
  const bin = atob(b64 + pad)
  const buf = new ArrayBuffer(bin.length)
  const out = new Uint8Array(buf)
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i)
  }
  return out
}

export async function registerStudentPasskey(input: {
  studentId: string
  studentName: string
  nis: string
}): Promise<{ credentialId: string; publicKeySpkiBase64: string }> {
  if (!isWebAuthnSupported()) {
    throw new Error(
      'Browser/perangkat ini belum mendukung WebAuthn Passkey (butuh HTTPS/localhost dengan sensor sidik jari/Windows Hello/FaceID). Gunakan opsi Kartu NFC atau USB Scanner.',
    )
  }

  const challengeBytes = new Uint8Array(32)
  crypto.getRandomValues(challengeBytes)
  const userIdBytes = new TextEncoder().encode(input.studentId)

  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: challengeBytes,
      rp: { name: 'Pondok TRX Biometrik' },
      user: {
        id: userIdBytes,
        name: `santri-${input.nis}`,
        displayName: `${input.studentName} (${input.nis})`,
      },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'preferred',
        residentKey: 'discouraged',
      },
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null

  if (!cred) {
    throw new Error('Pendaftaran passkey dibatalkan atau gagal.')
  }

  const attestation = cred.response as AuthenticatorAttestationResponse & {
    getPublicKey?: () => ArrayBuffer | null
  }
  const spki = attestation.getPublicKey?.()
  if (!spki) {
    throw new Error(
      'Browser tidak mengekspos kunci publik SPKI. Gunakan Chrome/Edge/Safari modern atau metode Kartu NFC/USB Fingerprint.',
    )
  }

  return {
    credentialId: bytesToBase64Url(cred.rawId),
    publicKeySpkiBase64: bytesToBase64(spki),
  }
}

export async function authenticateStudentPasskey(input: {
  challengeBase64Url: string
  credentialIds: string[]
}): Promise<{
  credentialId: string
  clientDataJsonBase64: string
  authenticatorDataBase64: string
  signatureBase64: string
}> {
  if (!isWebAuthnSupported()) {
    throw new Error('Perangkat ini tidak mendukung WebAuthn Passkey. Silakan gunakan PIN 4-Digit.')
  }

  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge: base64UrlToUint8Array(input.challengeBase64Url),
      allowCredentials: input.credentialIds.map((id) => ({
        type: 'public-key',
        id: base64UrlToUint8Array(id),
      })),
      userVerification: 'preferred',
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null

  if (!assertion) {
    throw new Error('Pemindaian biometrik dibatalkan.')
  }

  const resp = assertion.response as AuthenticatorAssertionResponse
  return {
    credentialId: bytesToBase64Url(assertion.rawId),
    clientDataJsonBase64: bytesToBase64Url(resp.clientDataJSON),
    authenticatorDataBase64: bytesToBase64Url(resp.authenticatorData),
    signatureBase64: bytesToBase64Url(resp.signature),
  }
}
