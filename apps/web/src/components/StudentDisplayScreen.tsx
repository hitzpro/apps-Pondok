import { useEffect, useState } from 'react'
import { formatRupiah, type BiometricMethod, type TerminalStatus } from '@pondok/shared'
import { apiFetch } from '../api.ts'
import { authenticateStudentPasskey, isWebAuthnSupported } from '../biometric.ts'
import { isSafeStudentImageUrl as isSafeImageUrl } from '../photo.ts'

export interface StudentBiometricRef {
  id: string
  method: BiometricMethod
  label: string
  credentialId: string
}

export interface TerminalSnapshot {
  id: string
  umkmId: string
  umkmName: string
  umkmCategory: string
  paired: boolean
  pairedAt: string | null
  pairingPin: string | null
  pairingPinExpiresAt: string | null
  status: TerminalStatus
  amountRupiah: number | null
  largeTransactionThresholdRupiah: number
  student: {
    id: string
    nis: string
    fullName: string
    className: string
    absenNo: number
    photoUrl: string
    status: string
    pinStatus: 'BELUM_ADA' | 'AKTIF' | 'TERKUNCI'
    failedAttempts: number
    dailyLimitRupiah: number
    remainingDailyLimitRupiah: number
    biometricMethods?: StudentBiometricRef[]
  } | null
  lastError: string | null
  lastReceipt: {
    receiptNo: string
    studentName: string
    amountRupiah: number
    remainingBalanceRupiah: number
    remainingDailyLimitRupiah: number
  } | null
  updatedAt: string
}

type InputMode = 'KOMPUTER' | 'TABLET'
type VerifyMethod = 'PIN' | 'BIOMETRIK'


export function StudentDisplayScreen() {
  const [paired, setPaired] = useState(false)
  const [loading, setLoading] = useState(true)
  const [terminal, setTerminal] = useState<TerminalSnapshot | null>(null)
  const [pairingInput, setPairingInput] = useState('')
  const [pinInput, setPinInput] = useState('')
  const [inputMode, setInputMode] = useState<InputMode>('TABLET')
  const [verifyMethod, setVerifyMethod] = useState<VerifyMethod>('PIN')
  const [rfidCardInput, setRfidCardInput] = useState('')
  const [bioFailCount, setBioFailCount] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  async function loadDisplayState() {
    try {
      const res = await apiFetch<{ paired: boolean; terminal: TerminalSnapshot | null }>(
        '/api/pos/terminal/display-state',
      )
      setPaired(res.paired)
      setTerminal(res.terminal)
    } catch {
      setPaired(false)
      setTerminal(null)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadDisplayState()
  }, [])

  // Aliran real-time dari server kasir -> layar santri
  useEffect(() => {
    if (!paired) return
    const es = new EventSource('/api/pos/terminal/stream?role=display', {
      withCredentials: true,
    })
    es.onmessage = (ev) => {
      try {
        const next = JSON.parse(ev.data) as TerminalSnapshot
        setTerminal(next)
        if (!next.paired) {
          setPaired(false)
          setPinInput('')
          setVerifyMethod('PIN')
          setBioFailCount(0)
        } else if (next.status !== 'AWAITING_PIN') {
          setPinInput('')
          setRfidCardInput('')
          setBioFailCount(0)
        } else if ((next.student?.biometricMethods?.length ?? 0) === 0) {
          setVerifyMethod('PIN')
        }
      } catch {
        // abaikan frame tidak valid
      }
    }
    es.onerror = () => {
      void loadDisplayState()
    }
    return () => {
      es.close()
    }
  }, [paired])

  // Dukungan keyboard fisik (untuk Mode Komputer & perangkat berkeyboard)
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      if (!paired) {
        if (/^\d$/.test(e.key)) {
          setPairingInput((prev) => (prev.length < 6 ? prev + e.key : prev))
        } else if (e.key === 'Backspace') {
          setPairingInput((prev) => prev.slice(0, -1))
        }
        return
      }
      if (terminal?.status === 'AWAITING_PIN' && terminal.student?.pinStatus === 'AKTIF') {
        if (/^\d$/.test(e.key)) {
          setPinInput((prev) => (prev.length < 4 ? prev + e.key : prev))
        } else if (e.key === 'Backspace') {
          setPinInput((prev) => prev.slice(0, -1))
        } else if (e.key === 'Enter' && pinInput.length === 4) {
          void submitStudentPin(pinInput)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [paired, terminal?.status, terminal?.student?.pinStatus, pinInput])

  async function handlePair(e?: React.FormEvent) {
    if (e) e.preventDefault()
    if (pairingInput.length !== 6) {
      setErr('Masukkan 6 digit PIN koneksi dari layar kasir')
      return
    }
    setErr(null)
    setSubmitting(true)
    try {
      const res = await apiFetch<{ paired: boolean; terminal: TerminalSnapshot }>(
        '/api/pos/terminal/pair',
        {
          method: 'POST',
          body: JSON.stringify({ pairingPin: pairingInput }),
        },
      )
      setPaired(res.paired)
      setTerminal(res.terminal)
      setPairingInput('')
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'PIN koneksi salah')
    } finally {
      setSubmitting(false)
    }
  }

  async function submitStudentPin(pinToSend: string) {
    if (pinToSend.length !== 4 || submitting) return
    setErr(null)
    setSubmitting(true)
    try {
      const res = await apiFetch<{ terminal: TerminalSnapshot }>('/api/pos/terminal/submit-pin', {
        method: 'POST',
        body: JSON.stringify({
          pin: pinToSend,
          idempotencyKey: `disp_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        }),
      })
      setTerminal(res.terminal)
      setPinInput('')
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'PIN tidak valid')
      setPinInput('')
    } finally {
      setSubmitting(false)
    }
  }

  async function submitPasskeyBiometric() {
    if (!terminal?.student?.biometricMethods?.length || submitting) return
    const passkeys = terminal.student.biometricMethods.filter(
      (b) => b.method === 'WEBAUTHN_PASSKEY',
    )
    if (passkeys.length === 0) {
      setErr('Santri ini memakai Kartu NFC / Scanner USB. Tempelkan kartu pada kolom di bawah.')
      return
    }
    setErr(null)
    setSubmitting(true)
    try {
      const ch = await apiFetch<{ challengeId: string; challenge: string }>(
        '/api/pos/terminal/biometric-challenge',
        { method: 'POST', body: JSON.stringify({}) },
      )
      const assertion = await authenticateStudentPasskey({
        challengeBase64Url: ch.challenge,
        credentialIds: passkeys.map((p) => p.credentialId),
      })
      const res = await apiFetch<{ terminal: TerminalSnapshot }>(
        '/api/pos/terminal/submit-biometric',
        {
          method: 'POST',
          body: JSON.stringify({
            challengeId: ch.challengeId,
            credentialId: assertion.credentialId,
            clientDataJsonBase64: assertion.clientDataJsonBase64,
            authenticatorDataBase64: assertion.authenticatorDataBase64,
            signatureBase64: assertion.signatureBase64,
            idempotencyKey: `disp_bio_${Date.now()}_${Math.random().toString(36).slice(2)}`,
          }),
        },
      )
      setTerminal(res.terminal)
      setBioFailCount(0)
    } catch (e) {
      const nextFails = bioFailCount + 1
      setBioFailCount(nextFails)
      const msgText = e instanceof Error ? e.message : 'Verifikasi biometrik gagal'
      if (nextFails >= 2 && terminal.student?.pinStatus === 'AKTIF') {
        setVerifyMethod('PIN')
        setErr(`${msgText}. Otomatis dialihkan ke mode PIN 4-Digit agar antrean tetap lancar.`)
      } else {
        setErr(msgText)
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function submitHardwareBiometricToken(e?: React.FormEvent) {
    if (e) e.preventDefault()
    const token = rfidCardInput.trim()
    if (!token || !terminal?.student?.biometricMethods?.length || submitting) return
    const hw = terminal.student.biometricMethods.find((b) => b.method !== 'WEBAUTHN_PASSKEY')
    setErr(null)
    setSubmitting(true)
    try {
      const ch = await apiFetch<{ challengeId: string; challenge: string }>(
        '/api/pos/terminal/biometric-challenge',
        { method: 'POST', body: JSON.stringify({}) },
      )
      const res = await apiFetch<{ terminal: TerminalSnapshot }>(
        '/api/pos/terminal/submit-biometric',
        {
          method: 'POST',
          body: JSON.stringify({
            challengeId: ch.challengeId,
            credentialId: hw?.credentialId || token,
            tokenSecret: token,
            idempotencyKey: `disp_rfid_${Date.now()}_${Math.random().toString(36).slice(2)}`,
          }),
        },
      )
      setTerminal(res.terminal)
      setRfidCardInput('')
      setBioFailCount(0)
    } catch (e) {
      const nextFails = bioFailCount + 1
      setBioFailCount(nextFails)
      setRfidCardInput('')
      const msgText = e instanceof Error ? e.message : 'Kartu / sidik jari tidak cocok'
      if (nextFails >= 2 && terminal.student?.pinStatus === 'AKTIF') {
        setVerifyMethod('PIN')
        setErr(`${msgText}. Otomatis dialihkan ke mode PIN 4-Digit.`)
      } else {
        setErr(msgText)
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function handleUnpair() {
    await apiFetch('/api/pos/terminal/unpair', { method: 'POST', body: JSON.stringify({}) })
    setPaired(false)
    setTerminal(null)
    setPinInput('')
    setVerifyMethod('PIN')
  }

  if (loading) {
    return (
      <main className="min-h-screen bg-white p-8 text-black">
        <div className="mx-auto max-w-md border border-black p-6 font-mono text-sm">
          Memeriksa koneksi Layar Santri...
        </div>
      </main>
    )
  }

  // Halaman Pairing 6-Digit
  if (!paired || !terminal) {
    const padDigits = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'HAPUS', '0', 'ULANGI']
    return (
      <main className="min-h-screen bg-white p-4 text-black md:p-8">
        <div className="mx-auto max-w-md border-2 border-black p-6 space-y-4">
          <div className="border-b border-black pb-3">
            <h1 className="text-lg font-bold uppercase">Layar Santri — Hubungkan ke Kasir</h1>
            <p className="mt-1 text-xs">
              Buka halaman <code>/kasir</code> di komputer kasir, lalu masukkan{' '}
              <strong>PIN Koneksi 6 Digit</strong> yang muncul di sana.
            </p>
          </div>

          {err && <div className="border border-black bg-neutral-100 p-3 text-xs font-bold">{err}</div>}

          <form onSubmit={handlePair} className="space-y-4">
            <div className="border-2 border-black bg-neutral-100 p-4 text-center">
              <div className="text-[11px] font-bold uppercase">PIN Koneksi 6 Digit</div>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={pairingInput}
                onChange={(e) => setPairingInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                className="mt-2 w-full border border-black bg-white px-3 py-2 text-center font-mono text-3xl font-bold tracking-[0.35em]"
              />
            </div>

            <div className="grid grid-cols-3 gap-2">
              {padDigits.map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    if (key === 'HAPUS') setPairingInput((p) => p.slice(0, -1))
                    else if (key === 'ULANGI') setPairingInput('')
                    else setPairingInput((p) => (p.length < 6 ? p + key : p))
                  }}
                  className="border border-black py-3 font-mono text-lg font-bold hover:bg-neutral-200 active:bg-black active:text-white"
                >
                  {key}
                </button>
              ))}
            </div>

            <button
              type="submit"
              disabled={submitting || pairingInput.length !== 6}
              className="w-full border border-black bg-black py-3 text-sm font-bold text-white disabled:opacity-40"
            >
              {submitting ? 'Menghubungkan...' : 'Hubungkan Layar Santri'}
            </button>
          </form>
        </div>
      </main>
    )
  }

  const numpadKeys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'HAPUS', '0', 'ULANGI']

  return (
    <main className="min-h-screen bg-white text-black">
      {/* Header Status Koneksi & Switcher Komputer vs iPad/Tablet */}
      <header className="border-b-2 border-black px-4 py-3">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="border border-black bg-black px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                TERHUBUNG
              </span>
              <h1 className="text-base font-bold uppercase">
                Layar Santri — {terminal.umkmName}
              </h1>
            </div>
            <p className="font-mono text-[11px]">
              Sinkronisasi langsung dengan komputer kasir ({terminal.umkmCategory})
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="flex border border-black">
              <button
                type="button"
                onClick={() => setInputMode('KOMPUTER')}
                className={`px-2.5 py-1 font-bold ${
                  inputMode === 'KOMPUTER' ? 'bg-black text-white' : 'bg-white text-black'
                }`}
              >
                Mode Komputer
              </button>
              <button
                type="button"
                onClick={() => setInputMode('TABLET')}
                className={`border-l border-black px-2.5 py-1 font-bold ${
                  inputMode === 'TABLET' ? 'bg-black text-white' : 'bg-white text-black'
                }`}
              >
                Mode iPad / Tablet
              </button>
            </div>

            <button
              type="button"
              onClick={handleUnpair}
              className="border border-black px-2.5 py-1 font-bold hover:bg-neutral-200"
            >
              Putuskan
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-4xl p-4 md:p-6">
        {terminal.status === 'IDLE' && (
          <section className="border-2 border-black p-8 text-center space-y-3">
            <div className="font-mono text-xs uppercase">Status Layar: Siap</div>
            <h2 className="text-2xl font-bold uppercase">Menunggu Input dari Kasir</h2>
            <p className="text-sm">
              Silakan serahkan barang belanjaan ke petugas kasir dan sebutkan kelas serta nama Anda.
            </p>
          </section>
        )}

        {terminal.status === 'AWAITING_PIN' && terminal.student && terminal.amountRupiah !== null && (
          <section className="border-2 border-black p-4 md:p-6 space-y-5">
            <div className="grid gap-4 md:grid-cols-2 items-center">
              {/* Kartu Identitas Santri + Foto */}
              <div className="flex items-center gap-4 border border-black bg-neutral-100 p-4">
                {isSafeImageUrl(terminal.student.photoUrl) ? (
                  <img
                    src={terminal.student.photoUrl}
                    alt={terminal.student.fullName}
                    className="h-24 w-24 border border-black object-cover"
                  />
                ) : (
                  <div className="flex h-24 w-24 shrink-0 flex-col items-center justify-center border border-black bg-white font-mono text-xs font-bold">
                    <span>FOTO</span>
                    <span>SANTRI</span>
                  </div>
                )}
                <div className="space-y-1 text-sm">
                  <div className="text-lg font-bold">{terminal.student.fullName}</div>
                  <div className="font-mono text-xs">
                    {terminal.student.className} · NIS {terminal.student.nis}
                  </div>
                  <div className="font-mono text-xs">
                    Sisa Batas Harian:{' '}
                    <strong>{formatRupiah(terminal.student.remainingDailyLimitRupiah)}</strong>
                  </div>
                </div>
              </div>

              {/* Nominal Terkunci */}
              <div className="border-2 border-black p-4 text-center">
                <div className="text-xs font-bold uppercase">Total yang Akan Dibayar</div>
                <div className="mt-1 font-mono text-4xl font-bold">
                  {formatRupiah(terminal.amountRupiah)}
                </div>
                {terminal.amountRupiah > terminal.largeTransactionThresholdRupiah && (
                  <div className="mt-2 border border-black bg-neutral-100 px-2 py-1 text-xs font-bold">
                    PERHATIAN: Nominal transaksi besar, cek ulang sebelum tekan PIN
                  </div>
                )}
              </div>
            </div>

            {(err || terminal.lastError) && (
              <div className="border-2 border-black bg-neutral-100 p-3 text-center text-sm font-bold">
                {err || terminal.lastError}
              </div>
            )}

            {terminal.student.status !== 'AKTIF' ? (
              <div className="border border-black bg-neutral-100 p-4 text-center text-sm font-bold">
                Status santri {terminal.student.status}, tidak dapat berbelanja.
              </div>
            ) : (
              <div className="space-y-4">
                {/* Pilihan Metode Verifikasi: PIN 4-Digit vs Biometrik / Kartu NFC */}
                {(terminal.student.biometricMethods?.length ?? 0) > 0 && (
                  <div className="flex justify-center">
                    <div className="inline-flex border-2 border-black text-xs">
                      <button
                        type="button"
                        disabled={terminal.student.pinStatus !== 'AKTIF'}
                        onClick={() => {
                          setErr(null)
                          setVerifyMethod('PIN')
                        }}
                        className={`px-4 py-2 font-bold disabled:opacity-40 ${
                          verifyMethod === 'PIN' ? 'bg-black text-white' : 'bg-white text-black'
                        }`}
                      >
                        Pakai PIN 4-Digit
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setErr(null)
                          setVerifyMethod('BIOMETRIK')
                        }}
                        className={`border-l-2 border-black px-4 py-2 font-bold ${
                          verifyMethod === 'BIOMETRIK' ? 'bg-black text-white' : 'bg-white text-black'
                        }`}
                      >
                        Scan Biometrik / Kartu NFC ({terminal.student.biometricMethods?.length})
                      </button>
                    </div>
                  </div>
                )}

                {verifyMethod === 'BIOMETRIK' && (terminal.student.biometricMethods?.length ?? 0) > 0 ? (
                  <div className="mx-auto max-w-md border-2 border-black bg-neutral-100 p-5 space-y-4 text-center">
                    <div className="text-xs font-bold uppercase">
                      Verifikasi Biometrik / Kartu Terdaftar
                    </div>
                    <div className="flex flex-wrap justify-center gap-1.5">
                      {terminal.student.biometricMethods!.map((b) => (
                        <span
                          key={b.id}
                          className="border border-black bg-white px-2 py-0.5 font-mono text-[11px] font-bold"
                        >
                          {b.method}: {b.label}
                        </span>
                      ))}
                    </div>

                    {terminal.student.biometricMethods!.some(
                      (b) => b.method === 'WEBAUTHN_PASSKEY',
                    ) && (
                      <button
                        type="button"
                        disabled={submitting || !isWebAuthnSupported()}
                        onClick={() => void submitPasskeyBiometric()}
                        className="w-full border-2 border-black bg-black py-4 text-base font-bold text-white disabled:opacity-40"
                      >
                        {submitting
                          ? 'Memeriksa Sidik Jari / Wajah...'
                          : isWebAuthnSupported()
                            ? 'Sentuh Sensor Sidik Jari / FaceID Sekarang'
                            : 'Browser Tidak Mendukung Passkey'}
                      </button>
                    )}

                    {terminal.student.biometricMethods!.some(
                      (b) => b.method !== 'WEBAUTHN_PASSKEY',
                    ) && (
                      <form onSubmit={submitHardwareBiometricToken} className="space-y-2 border-t border-black pt-3">
                        <label className="block text-xs font-bold uppercase">
                          Tap Kartu RFID/NFC atau Scan USB Fingerprint
                        </label>
                        <input
                          type="password"
                          value={rfidCardInput}
                          onChange={(e) => setRfidCardInput(e.target.value)}
                          placeholder="Tempelkan kartu atau scan di sini..."
                          className="w-full border-2 border-black bg-white px-3 py-2 text-center font-mono text-sm"
                        />
                        <button
                          type="submit"
                          disabled={submitting || !rfidCardInput.trim()}
                          className="w-full border border-black bg-black py-2.5 text-xs font-bold text-white disabled:opacity-40"
                        >
                          Verifikasi Kartu / Scanner & Bayar
                        </button>
                      </form>
                    )}

                    {terminal.student.pinStatus === 'AKTIF' && (
                      <button
                        type="button"
                        onClick={() => setVerifyMethod('PIN')}
                        className="border border-black bg-white px-3 py-1.5 text-xs font-bold hover:bg-neutral-200"
                      >
                        Ganti ke Input PIN 4-Digit
                      </button>
                    )}
                  </div>
                ) : terminal.student.pinStatus !== 'AKTIF' ? (
                  <div className="border border-black bg-neutral-100 p-4 text-center text-sm font-bold">
                    {terminal.student.pinStatus === 'BELUM_ADA'
                      ? 'PIN Anda belum diterbitkan. Silakan ke loket keuangan terlebih dahulu atau pakai Biometrik jika sudah terdaftar.'
                      : 'PIN Anda sedang TERKUNCI. Hubungi Wali Kelas dan Staf Keuangan untuk reset.'}
                  </div>
                ) : (
                  <>
                    <div className="text-center">
                      <div className="text-xs font-bold uppercase">
                        {inputMode === 'KOMPUTER'
                          ? 'Masukkan 4 Digit PIN (Ketik di Keyboard atau Klik Numpad)'
                          : 'Sentuh 4 Digit PIN Anda di Layar'}
                      </div>
                      <div className="mt-2 flex justify-center gap-3">
                        {[0, 1, 2, 3].map((idx) => (
                          <div
                            key={idx}
                            className="flex h-14 w-14 items-center justify-center border-2 border-black font-mono text-2xl font-bold"
                          >
                            {pinInput[idx] ? '●' : ''}
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Numpad Mode Komputer vs Mode iPad / Tablet */}
                    <div
                      className={
                        inputMode === 'TABLET'
                          ? 'mx-auto grid max-w-md grid-cols-3 gap-3'
                          : 'mx-auto grid max-w-xs grid-cols-3 gap-2'
                      }
                    >
                      {numpadKeys.map((key) => (
                        <button
                          key={key}
                          type="button"
                          disabled={submitting}
                          onClick={() => {
                            setErr(null)
                            if (key === 'HAPUS') setPinInput((p) => p.slice(0, -1))
                            else if (key === 'ULANGI') setPinInput('')
                            else setPinInput((p) => (p.length < 4 ? p + key : p))
                          }}
                          className={`border-2 border-black font-mono font-bold hover:bg-neutral-200 active:bg-black active:text-white ${
                            inputMode === 'TABLET' ? 'py-5 text-2xl' : 'py-3 text-lg'
                          }`}
                        >
                          {key}
                        </button>
                      ))}
                    </div>

                    <div className="mx-auto max-w-md">
                      <button
                        type="button"
                        disabled={submitting || pinInput.length !== 4}
                        onClick={() => void submitStudentPin(pinInput)}
                        className={`w-full border-2 border-black bg-black font-bold text-white disabled:opacity-40 ${
                          inputMode === 'TABLET' ? 'py-4 text-lg' : 'py-3 text-sm'
                        }`}
                      >
                        {submitting ? 'Memproses Pembayaran...' : 'KONFIRMASI & BAYAR'}
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </section>
        )}

        {terminal.status === 'PAID' && terminal.lastReceipt && (
          <section className="border-2 border-black p-6 text-center space-y-3">
            <div className="inline-block border border-black bg-black px-3 py-1 font-mono text-xs font-bold text-white">
              PEMBAYARAN BERHASIL
            </div>
            <h2 className="text-2xl font-bold">{terminal.lastReceipt.studentName}</h2>
            <div className="font-mono text-3xl font-bold">
              {formatRupiah(terminal.lastReceipt.amountRupiah)}
            </div>
            <div className="mx-auto max-w-sm border border-black bg-neutral-100 p-3 text-xs space-y-1">
              <div>
                No. Struk: <strong className="font-mono">{terminal.lastReceipt.receiptNo}</strong>
              </div>
              <div>
                Sisa Saldo Dompet:{' '}
                <strong className="font-mono">
                  {formatRupiah(terminal.lastReceipt.remainingBalanceRupiah)}
                </strong>
              </div>
              <div>
                Sisa Batas Jajan Hari Ini:{' '}
                <strong className="font-mono">
                  {formatRupiah(terminal.lastReceipt.remainingDailyLimitRupiah)}
                </strong>
              </div>
            </div>
            <p className="text-xs">Terima kasih. Layar akan siap kembali untuk antrean berikutnya.</p>
          </section>
        )}
      </div>
    </main>
  )
}
