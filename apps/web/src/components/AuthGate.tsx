import { useState } from 'react'
import { apiFetch, type AuthStatusResponse } from '../api.ts'

interface AuthGateProps {
  status: AuthStatusResponse
  apiHealth: string
  dbHealth: string
  onAuthenticated: () => void
}

export function AuthGate({ status, apiHealth, dbHealth, onAuthenticated }: AuthGateProps) {
  const [username, setUsername] = useState('')
  const [fullName, setFullName] = useState('')
  const [password, setPassword] = useState('')
  const [totpCode, setTotpCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function handleBootstrap(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      await apiFetch('/api/auth/bootstrap', {
        method: 'POST',
        body: JSON.stringify({ username, fullName, password }),
      })
      onAuthenticated()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membuat admin awal')
    } finally {
      setBusy(false)
    }
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      await apiFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username,
          password,
          totpCode: totpCode.trim() || undefined,
        }),
      })
      onAuthenticated()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login gagal')
    } finally {
      setBusy(false)
    }
  }

  async function handleEnableTotp(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      await apiFetch('/api/auth/totp/enable', {
        method: 'POST',
        body: JSON.stringify({ code: totpCode }),
      })
      onAuthenticated()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verifikasi TOTP gagal')
    } finally {
      setBusy(false)
    }
  }

  async function handleLogout() {
    await apiFetch('/api/auth/logout', { method: 'POST' })
    onAuthenticated()
  }

  return (
    <main className="min-h-screen bg-white p-6 text-black">
      <div className="mx-auto max-w-lg border border-black p-6">
        <div className="border-b border-black pb-3">
          <h1 className="text-xl font-bold tracking-tight">PONDOK TRX — FASE 1</h1>
          <p className="mt-1 text-xs">
            API: {apiHealth} | DB: {dbHealth}
          </p>
        </div>

        {error && (
          <div className="mt-4 border border-black bg-neutral-100 p-3 text-sm font-medium">
            {error}
          </div>
        )}

        {!status.bootstrapped ? (
          <form onSubmit={handleBootstrap} className="mt-5 space-y-4">
            <div className="border border-black p-3 text-xs">
              Belum ada akun pengguna di sistem. Klaim akun <strong>Admin Keuangan</strong> pertama
              untuk memulai operasional Fase 1.
            </div>
            <div>
              <label className="block text-xs font-bold uppercase">Username</label>
              <input
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin.keuangan"
                className="mt-1 w-full border border-black px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold uppercase">Nama Lengkap</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Kepala Keuangan Pondok"
                className="mt-1 w-full border border-black px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold uppercase">Password (min. 8 karakter)</label>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 w-full border border-black px-3 py-2 text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full border border-black bg-black px-4 py-2 text-sm font-bold text-white hover:bg-neutral-800 disabled:opacity-50"
            >
              {busy ? 'Memproses...' : 'Klaim Akun Admin Keuangan'}
            </button>
          </form>
        ) : status.user && status.totpPending && status.totpSetup ? (
          <form onSubmit={handleEnableTotp} className="mt-5 space-y-4">
            <div className="border border-black p-3 text-xs space-y-2">
              <p className="font-bold">Aktivasi 2FA (TOTP) Wajib untuk {status.user.role}</p>
              <p>Masukkan secret berikut ke aplikasi Authenticator (Google Authenticator / Authy):</p>
              <div className="border border-black bg-neutral-100 p-2 font-mono text-sm break-all">
                {status.totpSetup.secret}
              </div>
              <p className="font-mono text-[11px] break-all">{status.totpSetup.otpauthUri}</p>
            </div>
            <div>
              <label className="block text-xs font-bold uppercase">Kode TOTP 6 Digit</label>
              <input
                type="text"
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={6}
                required
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder="123456"
                className="mt-1 w-full border border-black px-3 py-2 font-mono text-sm"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={busy}
                className="flex-1 border border-black bg-black px-4 py-2 text-sm font-bold text-white hover:bg-neutral-800 disabled:opacity-50"
              >
                {busy ? 'Memverifikasi...' : 'Aktifkan 2FA & Masuk'}
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="border border-black px-4 py-2 text-sm font-bold hover:bg-neutral-100"
              >
                Keluar
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleLogin} className="mt-5 space-y-4">
            <div>
              <label className="block text-xs font-bold uppercase">Username</label>
              <input
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="mt-1 w-full border border-black px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold uppercase">Password</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 w-full border border-black px-3 py-2 text-sm"
              />
            </div>
            {status.totpRequired !== false ? (
              <div>
                <label className="block text-xs font-bold uppercase">
                  Kode 2FA TOTP (Wajib jika peran keuangan/operator & sudah aktif)
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="6 digit (kosongkan jika bukan peran 2FA)"
                  className="mt-1 w-full border border-black px-3 py-2 font-mono text-sm"
                />
              </div>
            ) : (
              <div className="border border-black bg-neutral-100 p-2 text-xs">
                Mode Lokal: Verifikasi Google Authenticator (2FA TOTP) sedang disimpan / dinonaktifkan sementara agar login lebih praktis.
              </div>
            )}
            <button
              type="submit"
              disabled={busy}
              className="w-full border border-black bg-black px-4 py-2 text-sm font-bold text-white hover:bg-neutral-800 disabled:opacity-50"
            >
              {busy ? 'Masuk...' : 'Login'}
            </button>
          </form>
        )}
      </div>
    </main>
  )
}

export default AuthGate
