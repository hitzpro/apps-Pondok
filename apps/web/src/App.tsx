import { useEffect, useState } from 'react'
import { apiFetch, type AuthStatusResponse } from './api.ts'
import { AuthGate } from './components/AuthGate.tsx'
import { RingkasanPanel } from './components/RingkasanPanel.tsx'
import { MasterPanel } from './components/MasterPanel.tsx'
import { TopupPanel } from './components/TopupPanel.tsx'
import { LedgerPanel } from './components/LedgerPanel.tsx'
import { UsersPanel } from './components/UsersPanel.tsx'
import { AuditPanel } from './components/AuditPanel.tsx'
import { PosPanel } from './components/PosPanel.tsx'
import { PinPanel } from './components/PinPanel.tsx'
import { SettlementPanel } from './components/SettlementPanel.tsx'
import { KegiatanWaPanel } from './components/KegiatanWaPanel.tsx'
import { StudentDisplayScreen } from './components/StudentDisplayScreen.tsx'
import { GuardianPortalPanel } from './components/GuardianPortalPanel.tsx'
import { ReportsPanel } from './components/ReportsPanel.tsx'
import { OpsPhase5Panel } from './components/OpsPhase5Panel.tsx'

type TabId =
  | 'ringkasan'
  | 'master'
  | 'topup'
  | 'pos'
  | 'pin'
  | 'settlement'
  | 'kegiatan'
  | 'ledger'
  | 'users'
  | 'audit'
  | 'ortu'
  | 'laporan'
  | 'ops'

export default function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname)
  const [apiHealth, setApiHealth] = useState('...')
  const [dbHealth, setDbHealth] = useState('...')
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<TabId>('ringkasan')
  const [refreshTick, setRefreshTick] = useState(0)

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname)
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  function navigateTo(nextPath: '/' | '/kasir' | '/ortu') {
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath)
      setPathname(nextPath)
    }
  }

  async function loadStatus() {
    if (pathname === '/layar-santri') return
    setLoadError(null)
    try {
      const [hApi, hDb, auth] = await Promise.all([
        apiFetch<{ status: string }>('/api/health').catch(() => ({ status: 'error' })),
        apiFetch<{ status: string; db?: string }>('/api/health/db').catch(() => ({
          status: 'error',
          db: 'error',
        })),
        apiFetch<AuthStatusResponse>('/api/auth/status'),
      ])
      setApiHealth(hApi.status)
      setDbHealth(hDb.db ?? hDb.status)
      setAuthStatus(auth)
    } catch (err) {
      setApiHealth('error')
      setLoadError(
        err instanceof Error
          ? err.message
          : 'Tidak dapat terhubung ke server API (apps/api-core)',
      )
    }
  }

  useEffect(() => {
    void loadStatus()
  }, [refreshTick, pathname])

  // Rute terpisah /layar-santri: perangkat pembeli (komputer/iPad) terhubung via PIN 6-digit
  if (pathname === '/layar-santri') {
    return <StudentDisplayScreen />
  }

  async function handleLogout() {
    await apiFetch('/api/auth/logout', { method: 'POST' })
    setActiveTab('ringkasan')
    navigateTo('/')
    setRefreshTick((t) => t + 1)
  }

  if (loadError && !authStatus) {
    return (
      <main className="min-h-screen bg-white p-8 text-black">
        <div className="mx-auto max-w-md border border-black p-6 space-y-3">
          <h1 className="text-base font-bold uppercase">PONDOK TRX — KONEKSI API GAGAL</h1>
          <p className="border border-black bg-neutral-100 p-3 font-mono text-xs">{loadError}</p>
          <p className="text-xs">
            Pastikan server backend <code>apps/api-core</code> berjalan di port <code>3100</code>.
          </p>
          <button
            type="button"
            onClick={() => setRefreshTick((t) => t + 1)}
            className="border border-black bg-black px-4 py-2 text-xs font-bold text-white"
          >
            Coba Lagi
          </button>
        </div>
      </main>
    )
  }

  if (!authStatus) {
    return (
      <main className="min-h-screen bg-white p-8 text-black">
        <div className="mx-auto max-w-md border border-black p-6 font-mono text-sm">
          Memuat Pondok TRX...
        </div>
      </main>
    )
  }

  if (!authStatus.user || authStatus.totpPending) {
    return (
      <AuthGate
        status={authStatus}
        apiHealth={apiHealth}
        dbHealth={dbHealth}
        onAuthenticated={() => setRefreshTick((t) => t + 1)}
      />
    )
  }

  const user = authStatus.user

  // Rute terpisah /ortu atau akun dengan peran WALI_SANTRI langsung fokus ke Portal Orang Tua
  if (pathname === '/ortu' || user.role === 'WALI_SANTRI') {
    const canAccessOrtu =
      user.role === 'WALI_SANTRI' ||
      user.role === 'ADMIN_KEUANGAN' ||
      user.role === 'PIMPINAN'
    return (
      <div className="min-h-screen bg-white text-black">
        <header className="border-b-2 border-black px-4 py-3">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-lg font-bold tracking-tight uppercase">
                Pondok TRX — Portal Orang Tua / Wali Santri
              </h1>
              <p className="font-mono text-xs">
                API: {apiHealth} | DB: {dbHealth}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {user.role !== 'WALI_SANTRI' && (
                <button
                  type="button"
                  onClick={() => navigateTo('/')}
                  className="border border-black bg-white px-3 py-1 font-bold hover:bg-neutral-200"
                >
                  Kembali ke Dashboard Staf
                </button>
              )}
              <div className="border border-black px-2.5 py-1">
                <strong>{user.fullName}</strong> · <span className="font-mono">{user.role}</span>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                className="border border-black bg-black px-3 py-1 font-bold text-white hover:bg-neutral-800"
              >
                Keluar
              </button>
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-5xl p-4">
          {canAccessOrtu ? (
            <GuardianPortalPanel user={user} />
          ) : (
            <div className="border border-black p-4 text-sm">
              Peran Anda ({user.role}) tidak memiliki akses ke Portal Orang Tua.{' '}
              <button
                type="button"
                onClick={() => navigateTo('/')}
                className="ml-2 border border-black px-2 py-1 text-xs font-bold"
              >
                Kembali
              </button>
            </div>
          )}
        </main>
      </div>
    )
  }

  // Rute terpisah /kasir: fokus layar penuh kasir UMKM
  if (pathname === '/kasir') {
    const canAccessKasir =
      user.role === 'UMKM' ||
      user.role === 'ADMIN_KEUANGAN' ||
      user.role === 'STAF_KEUANGAN' ||
      user.role === 'PIMPINAN'
    return (
      <div className="min-h-screen bg-white text-black">
        <header className="border-b-2 border-black px-4 py-3">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-lg font-bold tracking-tight uppercase">
                Pondok TRX — Kasir UMKM (/kasir)
              </h1>
              <p className="font-mono text-xs">
                API: {apiHealth} | DB: {dbHealth}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <div className="border border-black px-2.5 py-1">
                <strong>{user.fullName}</strong> · <span className="font-mono">{user.role}</span>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                className="border border-black bg-black px-3 py-1 font-bold text-white hover:bg-neutral-800"
              >
                Keluar
              </button>
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-6xl p-4">
          {canAccessKasir ? (
            <PosPanel user={user} isStandaloneRoute onNavigateRoute={navigateTo} />
          ) : (
            <div className="border border-black p-4 text-sm">
              Peran Anda ({user.role}) tidak memiliki akses ke layar kasir UMKM.{' '}
              <button
                type="button"
                onClick={() => navigateTo('/')}
                className="ml-2 border border-black px-2 py-1 text-xs font-bold"
              >
                Kembali
              </button>
            </div>
          )}
        </main>
      </div>
    )
  }

  const tabs: Array<{ id: TabId; label: string; visible: boolean }> = [
    { id: 'ringkasan', label: '1. Ringkasan & Keseimbangan', visible: true },
    {
      id: 'master',
      label: '2. Data Master & VA',
      visible:
        user.role === 'ADMIN_KEUANGAN' ||
        user.role === 'STAF_KEUANGAN' ||
        user.role === 'WALI_KELAS' ||
        user.role === 'PIMPINAN',
    },
    {
      id: 'topup',
      label: '3. Top-Up Loket (Tunai)',
      visible:
        user.role === 'ADMIN_KEUANGAN' ||
        user.role === 'STAF_KEUANGAN' ||
        user.role === 'PIMPINAN',
    },
    {
      id: 'pos',
      label: '4. Kasir UMKM (POS)',
      visible:
        user.role === 'UMKM' ||
        user.role === 'ADMIN_KEUANGAN' ||
        user.role === 'STAF_KEUANGAN' ||
        user.role === 'PIMPINAN',
    },
    {
      id: 'pin',
      label: '5. PIN & Biometrik',
      visible:
        user.role === 'ADMIN_KEUANGAN' ||
        user.role === 'STAF_KEUANGAN' ||
        user.role === 'WALI_KELAS' ||
        user.role === 'PIMPINAN',
    },
    {
      id: 'settlement',
      label: '6. Settlement UMKM',
      visible:
        user.role === 'UMKM' ||
        user.role === 'ADMIN_KEUANGAN' ||
        user.role === 'STAF_KEUANGAN' ||
        user.role === 'PIMPINAN',
    },
    {
      id: 'kegiatan',
      label: '7. Kegiatan & WA',
      visible:
        user.role === 'ADMIN_KEUANGAN' ||
        user.role === 'STAF_KEUANGAN' ||
        user.role === 'WALI_KELAS' ||
        user.role === 'PIMPINAN',
    },
    {
      id: 'ledger',
      label: '8. Ledger & Jurnal',
      visible:
        user.role === 'ADMIN_KEUANGAN' ||
        user.role === 'STAF_KEUANGAN' ||
        user.role === 'PIMPINAN',
    },
    {
      id: 'users',
      label: '9. Pengguna & RBAC',
      visible:
        user.role === 'ADMIN_KEUANGAN' ||
        user.role === 'PIMPINAN' ||
        user.role === 'OPERATOR_TEKNIS',
    },
    {
      id: 'audit',
      label: '10. Audit Log',
      visible:
        user.role === 'ADMIN_KEUANGAN' ||
        user.role === 'PIMPINAN' ||
        user.role === 'OPERATOR_TEKNIS',
    },
    {
      id: 'laporan',
      label: '11. Laporan & Yayasan',
      visible:
        user.role === 'ADMIN_KEUANGAN' ||
        user.role === 'STAF_KEUANGAN' ||
        user.role === 'PIMPINAN',
    },
    {
      id: 'ops',
      label: '12. Tagihan & Kebijakan',
      visible:
        user.role === 'ADMIN_KEUANGAN' ||
        user.role === 'STAF_KEUANGAN' ||
        user.role === 'PIMPINAN' ||
        user.role === 'OPERATOR_TEKNIS',
    },
    {
      id: 'ortu',
      label: 'Portal Wali',
      visible: user.role === 'ADMIN_KEUANGAN' || user.role === 'PIMPINAN',
    },
  ]

  const visibleTabs = tabs.filter((t) => t.visible)
  const effectiveTab = visibleTabs.some((t) => t.id === activeTab) ? activeTab : 'ringkasan'

  return (
    <div className="min-h-screen bg-white text-black">
      <header className="border-b-2 border-black px-4 py-3">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold tracking-tight uppercase">
              Pondok TRX — Keuangan & Kantin Santri
            </h1>
            <p className="font-mono text-xs">
              API: {apiHealth} | DB: {dbHealth}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            {(user.role === 'ADMIN_KEUANGAN' || user.role === 'PIMPINAN') && (
              <button
                type="button"
                onClick={() => navigateTo('/ortu')}
                className="border border-black bg-white px-2.5 py-1 font-bold hover:bg-neutral-200"
              >
                Buka /ortu
              </button>
            )}
            <div className="border border-black px-2.5 py-1">
              <strong>{user.fullName}</strong> · <span className="font-mono">{user.role}</span>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="border border-black bg-black px-3 py-1 font-bold text-white hover:bg-neutral-800"
            >
              Keluar
            </button>
          </div>
        </div>
      </header>

      <nav className="border-b border-black bg-neutral-100 px-4">
        <div className="mx-auto flex max-w-6xl flex-wrap gap-1 py-2">
          {visibleTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`border border-black px-3 py-1.5 text-xs font-bold ${
                effectiveTab === tab.id
                  ? 'bg-black text-white'
                  : 'bg-white text-black hover:bg-neutral-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </nav>

      <main className="mx-auto max-w-6xl p-4">
        {effectiveTab === 'ringkasan' && (
          <RingkasanPanel
            key={refreshTick}
            user={user}
            onRefreshGlobal={() => setRefreshTick((t) => t + 1)}
          />
        )}
        {effectiveTab === 'master' && <MasterPanel user={user} />}
        {effectiveTab === 'topup' && <TopupPanel user={user} />}
        {effectiveTab === 'pos' && <PosPanel user={user} onNavigateRoute={navigateTo} />}
        {effectiveTab === 'pin' && <PinPanel user={user} />}
        {effectiveTab === 'settlement' && <SettlementPanel user={user} />}
        {effectiveTab === 'kegiatan' && <KegiatanWaPanel user={user} />}
        {effectiveTab === 'ledger' && <LedgerPanel user={user} />}
        {effectiveTab === 'users' && <UsersPanel user={user} />}
        {effectiveTab === 'audit' && <AuditPanel user={user} />}
        {effectiveTab === 'laporan' && <ReportsPanel user={user} />}
        {effectiveTab === 'ops' && <OpsPhase5Panel user={user} />}
        {effectiveTab === 'ortu' && <GuardianPortalPanel user={user} />}
      </main>
    </div>
  )
}