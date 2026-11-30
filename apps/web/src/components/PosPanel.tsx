import { useEffect, useState } from 'react'
import {
  CASH_BUYER_CATEGORIES,
  formatRupiah,
  formatWib,
  type CashBuyerCategory,
  type UmkmTxStatus,
} from '@pondok/shared'
import { apiFetch, type PublicUser } from '../api.ts'
import { isSafeStudentImageUrl as isSafeImageUrl } from '../photo.ts'
import type { TerminalSnapshot } from './StudentDisplayScreen.tsx'

interface PosClassOption {
  id: string
  name: string
  level: string
  gender: 'PUTRA' | 'PUTRI'
}

interface PosUmkmOption {
  id: string
  name: string
  category: string
  balanceRupiah: number
}

interface LookedUpStudent {
  id: string
  nis: string
  fullName: string
  classId: string
  className: string
  absenNo: number
  photoUrl: string
  status: string
  pinStatus: 'BELUM_ADA' | 'AKTIF' | 'TERKUNCI'
  failedAttempts: number
  dailyLimitRupiah: number
  spentTodayRupiah: number
  remainingDailyLimitRupiah: number
}

interface PosSummaryResponse {
  todayWib: string
  perUmkm: Array<{
    umkmId: string
    name: string
    category: string
    hakUmkmBalanceRupiah: number
    todaySalesCount: number
    todaySalesRupiah: number
    todayVoidCount: number
    todayCashSalesRupiah: number
  }>
  transactions: Array<{
    id: string
    umkmName: string
    studentName: string
    studentNis: string
    className: string
    amountRupiah: number
    itemNote: string | null
    status: UmkmTxStatus
    receiptNo: string
    voidReason: string | null
    canVoidNow: boolean
    createdAt: string
  }>
  cashSales: Array<{
    id: string
    umkmName: string
    amountRupiah: number
    note: string
    createdAt: string
  }>
}


export function PosPanel({
  user,
  isStandaloneRoute = false,
  onNavigateRoute,
}: {
  user: PublicUser
  isStandaloneRoute?: boolean
  onNavigateRoute?: (path: '/' | '/kasir') => void
}) {
  const [classes, setClasses] = useState<PosClassOption[]>([])
  const [umkmList, setUmkmList] = useState<PosUmkmOption[]>([])
  const [largeThreshold, setLargeThreshold] = useState(50000)
  const [summary, setSummary] = useState<PosSummaryResponse | null>(null)

  // Pengaman terminal UMKM: terkunci ke 1 unit UMKM agar kasir tidak salah pindah unit
  const [lockedUmkmId, setLockedUmkmId] = useState('')
  const [pendingSelectUmkmId, setPendingSelectUmkmId] = useState('')
  const [confirmSwitchOpen, setConfirmSwitchOpen] = useState(false)

  // State pairing & preview Layar Santri real-time
  const [terminal, setTerminal] = useState<TerminalSnapshot | null>(null)
  const [fallbackPin, setFallbackPin] = useState('')

  // Input belanja & pencarian nama santri per kelas
  const [amountRupiah, setAmountRupiah] = useState('5000')
  const [lookupClassId, setLookupClassId] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<LookedUpStudent[]>([])

  // Penjualan Tunai Non-Santri (dropdown tanpa ketik-ketik)
  const [cashAmount, setCashAmount] = useState('')
  const [cashBuyerCategory, setCashBuyerCategory] = useState<CashBuyerCategory>('Tamu')

  // Void reason per tx
  const [voidReasons, setVoidReasons] = useState<Record<string, string>>({})

  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const canOperateCashier = user.role === 'UMKM' || user.role === 'ADMIN_KEUANGAN'
  const activeUmkm = umkmList.find((u) => u.id === lockedUmkmId) ?? null

  async function loadSummaryAndMeta() {
    try {
      const [cfg, sum] = await Promise.all([
        apiFetch<{
          classes: PosClassOption[]
          umkm: PosUmkmOption[]
          largeTransactionThresholdRupiah: number
        }>('/api/pos/classes'),
        apiFetch<PosSummaryResponse>('/api/pos/summary'),
      ])
      setClasses(cfg.classes)
      setUmkmList(cfg.umkm)
      setLargeThreshold(cfg.largeTransactionThresholdRupiah)
      setSummary(sum)

      if (cfg.umkm.length === 1 && cfg.umkm[0]) {
        setLockedUmkmId(cfg.umkm[0].id)
      } else if (cfg.umkm.length > 1 && !pendingSelectUmkmId && cfg.umkm[0]) {
        setPendingSelectUmkmId(cfg.umkm[0].id)
      }

      if (cfg.classes[0] && !lookupClassId) {
        setLookupClassId(cfg.classes[0].id)
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat data kasir UMKM')
    }
  }

  useEffect(() => {
    void loadSummaryAndMeta()
  }, [user.id])

  // Ambil state terminal aktif saat activeUmkm terkunci
  useEffect(() => {
    if (!canOperateCashier || !activeUmkm) {
      setTerminal(null)
      return
    }
    let cancelled = false
    apiFetch<{ terminal: TerminalSnapshot }>(
      `/api/pos/terminal/cashier-state?umkmId=${encodeURIComponent(activeUmkm.id)}`,
    )
      .then((res) => {
        if (!cancelled) setTerminal(res.terminal)
      })
      .catch((e) => {
        if (!cancelled) {
          const msgText = e instanceof Error ? e.message : 'Gagal terhubung ke terminal kasir'
          if (msgText.includes('404') || msgText.toLowerCase().includes('not found')) {
            setErr(
              'Endpoint terminal kasir tidak ditemukan (404). Pastikan folder apps/api-core, packages/shared, dan packages/db sudah ter-update lalu restart server API/dev.',
            )
          } else {
            setErr(msgText)
          }
        }
      })
    return () => {
      cancelled = true
    }
  }, [canOperateCashier, activeUmkm?.id])

  // Langganan SSE real-time agar Preview Layar Santri di sisi kasir langsung ikut berubah
  const terminalId = terminal?.id
  useEffect(() => {
    if (!canOperateCashier || !terminalId) return
    const es = new EventSource(
      `/api/pos/terminal/stream?terminalId=${encodeURIComponent(terminalId)}`,
      { withCredentials: true },
    )
    es.onmessage = (ev) => {
      try {
        const next = JSON.parse(ev.data) as TerminalSnapshot
        setTerminal(next)
        if (next.status === 'PAID') {
          setFallbackPin('')
          void loadSummaryAndMeta()
        }
      } catch {
        // abaikan frame tidak valid
      }
    }
    return () => {
      es.close()
    }
  }, [canOperateCashier, terminalId])

  const orderActive = terminal?.status === 'AWAITING_PIN'

  // Pencarian santri otomatis berdasarkan filter kelas & ketikan nama
  useEffect(() => {
    if (!canOperateCashier || !lookupClassId || orderActive) return
    let cancelled = false
    apiFetch<{ students: LookedUpStudent[] }>(
      `/api/pos/lookup?classId=${encodeURIComponent(lookupClassId)}&q=${encodeURIComponent(searchQuery.trim())}`,
    )
      .then((res) => {
        if (!cancelled) setSearchResults(res.students)
      })
      .catch(() => {
        if (!cancelled) setSearchResults([])
      })
    return () => {
      cancelled = true
    }
  }, [canOperateCashier, lookupClassId, searchQuery, orderActive])

  async function handleGeneratePin() {
    if (!activeUmkm) return
    setMsg(null)
    setErr(null)
    try {
      const res = await apiFetch<{ terminal: TerminalSnapshot }>('/api/pos/terminal/generate-pin', {
        method: 'POST',
        body: JSON.stringify({ umkmId: activeUmkm.id }),
      })
      setTerminal(res.terminal)
      setMsg('PIN koneksi baru dibuat. Masukkan 6 digit PIN tersebut di halaman /layar-santri.')
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal membuat PIN koneksi')
    }
  }

  async function handleDisconnectDisplay() {
    if (!activeUmkm) return
    setMsg(null)
    setErr(null)
    try {
      const res = await apiFetch<{ terminal: TerminalSnapshot }>('/api/pos/terminal/disconnect', {
        method: 'POST',
        body: JSON.stringify({ umkmId: activeUmkm.id }),
      })
      setTerminal(res.terminal)
      setMsg('Koneksi Layar Santri diputus.')
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memutus layar santri')
    }
  }

  async function handleSelectAndLockStudent(stu: LookedUpStudent) {
    if (!activeUmkm) return
    setMsg(null)
    setErr(null)
    const numericAmount = Number(amountRupiah)
    if (!Number.isInteger(numericAmount) || numericAmount < 500) {
      setErr('Nominal belanja minimal Rp 500')
      return
    }
    try {
      const res = await apiFetch<{ terminal: TerminalSnapshot }>('/api/pos/terminal/lock-order', {
        method: 'POST',
        body: JSON.stringify({
          umkmId: activeUmkm.id,
          studentId: stu.id,
          amountRupiah: numericAmount,
        }),
      })
      setTerminal(res.terminal)
      setFallbackPin('')
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengirim tagihan ke Layar Santri')
    }
  }

  async function handleCancelOrResetOrder() {
    if (!activeUmkm) return
    setMsg(null)
    setErr(null)
    try {
      const res = await apiFetch<{ terminal: TerminalSnapshot }>('/api/pos/terminal/cancel-order', {
        method: 'POST',
        body: JSON.stringify({ umkmId: activeUmkm.id }),
      })
      setTerminal(res.terminal)
      setFallbackPin('')
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mereset layar')
    }
  }

  async function handleFallbackCheckout(e: React.FormEvent) {
    e.preventDefault()
    if (!activeUmkm || !terminal?.student || terminal.amountRupiah === null) return
    setMsg(null)
    setErr(null)
    try {
      const res = await apiFetch<{
        transaction: { receiptNo: string; amountRupiah: number }
      }>('/api/pos/checkout', {
        method: 'POST',
        body: JSON.stringify({
          umkmId: activeUmkm.id,
          studentId: terminal.student.id,
          amountRupiah: terminal.amountRupiah,
          pin: fallbackPin,
          idempotencyKey: `pos_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        }),
      })
      setMsg(
        `Pembayaran berhasil! Struk ${res.transaction.receiptNo} — ${formatRupiah(res.transaction.amountRupiah)}`,
      )
      setFallbackPin('')
      setSearchQuery('')
      await loadSummaryAndMeta()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Pembayaran gagal')
      setFallbackPin('')
    }
  }

  async function handleVoid(txId: string) {
    setMsg(null)
    setErr(null)
    const reason = (voidReasons[txId] ?? '').trim() || 'Salah input harga di kasir'
    try {
      await apiFetch(`/api/pos/transactions/${txId}/void`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      })
      setMsg('Transaksi berhasil dibatalkan (void) dan saldo santri dikembalikan.')
      await loadSummaryAndMeta()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal membatalkan transaksi')
    }
  }

  async function handleRecordCashSale(e: React.FormEvent) {
    e.preventDefault()
    if (!activeUmkm) return
    setMsg(null)
    setErr(null)
    try {
      await apiFetch('/api/pos/cash-sales', {
        method: 'POST',
        body: JSON.stringify({
          umkmId: activeUmkm.id,
          amountRupiah: Number(cashAmount),
          note: `Tunai Non-Santri: ${cashBuyerCategory}`,
        }),
      })
      setCashAmount('')
      setMsg(
        `Penjualan tunai (${cashBuyerCategory}) di ${activeUmkm.name} tercatat terpisah dari dompet santri.`,
      )
      await loadSummaryAndMeta()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mencatat penjualan tunai')
    }
  }

  return (
    <div className="space-y-6">
      {/* Bar Navigasi Mode Rute Terpisah (/kasir & /layar-santri) */}
      <section className="flex flex-wrap items-center justify-between gap-2 border border-black bg-neutral-100 px-3 py-2 text-xs">
        <div>
          <strong>Mode Terminal Kasir:</strong>{' '}
          {isStandaloneRoute ? (
            <span className="font-mono">/kasir (Halaman Khusus Kasir)</span>
          ) : (
            <span>Terintegrasi di Dashboard</span>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {!isStandaloneRoute && onNavigateRoute && (
            <button
              type="button"
              onClick={() => onNavigateRoute('/kasir')}
              className="border border-black bg-black px-2.5 py-1 font-bold text-white"
            >
              Buka Halaman /kasir
            </button>
          )}
          {isStandaloneRoute && onNavigateRoute && (
            <button
              type="button"
              onClick={() => onNavigateRoute('/')}
              className="border border-black bg-white px-2.5 py-1 font-bold hover:bg-neutral-200"
            >
              Kembali ke Dashboard Utama
            </button>
          )}
          <a
            href="/layar-santri"
            target="_blank"
            rel="noopener noreferrer"
            className="border border-black bg-white px-2.5 py-1 font-bold hover:bg-neutral-200"
          >
            Buka /layar-santri (Tab / Perangkat Lain) ↗
          </a>
        </div>
      </section>

      {msg && <div className="border border-black bg-neutral-100 p-3 text-sm">{msg}</div>}
      {err && <div className="border border-black bg-neutral-100 p-3 text-sm font-bold">{err}</div>}

      {/* Ringkasan Harian UMKM */}
      {summary && (
        <section className="border border-black p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black pb-2">
            <h3 className="text-sm font-bold uppercase">Ringkasan Kasir Hari Ini ({summary.todayWib} WIB)</h3>
            <span className="font-mono text-xs">{summary.perUmkm.length} Unit UMKM</span>
          </div>
          {summary.perUmkm.length === 0 ? (
            <p className="mt-3 text-xs">
              Belum ada unit UMKM terdaftar. Admin Keuangan dapat mendaftarkan UMKM di Data Master
              atau muat data contoh pilot.
            </p>
          ) : (
            <div className="mt-3 grid gap-3 md:grid-cols-3">
              {summary.perUmkm.map((u) => (
                <div key={u.umkmId} className="border border-black p-3 text-xs space-y-1">
                  <div className="font-bold uppercase">
                    {u.name} ({u.category})
                  </div>
                  <div className="flex justify-between">
                    <span>Belanja Santri Hari Ini ({u.todaySalesCount}x):</span>
                    <strong className="font-mono">{formatRupiah(u.todaySalesRupiah)}</strong>
                  </div>
                  <div className="flex justify-between">
                    <span>Tunai Non-Santri Hari Ini:</span>
                    <span className="font-mono">{formatRupiah(u.todayCashSalesRupiah)}</span>
                  </div>
                  <div className="flex justify-between border-t border-black pt-1">
                    <span>Total Hak Tagih ke Pondok:</span>
                    <strong className="font-mono">{formatRupiah(u.hakUmkmBalanceRupiah)}</strong>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Pengaman Identitas Unit Kasir UMKM + Status Koneksi Layar Santri */}
      {canOperateCashier && umkmList.length > 0 && (
        <section className="border-2 border-black bg-neutral-100 p-3 space-y-3">
          {!activeUmkm ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs">
                <strong>Kunci Unit Kasir Sebelum Melayani:</strong> Pilih unit UMKM tempat Anda
                bertugas saat ini agar transaksi tidak salah masuk ke kantin lain.
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={pendingSelectUmkmId}
                  onChange={(e) => setPendingSelectUmkmId(e.target.value)}
                  className="border border-black bg-white px-2 py-1 text-xs font-bold"
                >
                  {umkmList.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.category})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    if (pendingSelectUmkmId) setLockedUmkmId(pendingSelectUmkmId)
                  }}
                  className="border border-black bg-black px-3 py-1 text-xs font-bold text-white"
                >
                  Kunci Terminal ke Unit Ini
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs">
                  <span className="border border-black bg-black px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                    TERKUNCI
                  </span>{' '}
                  Unit Kasir Aktif:{' '}
                  <strong className="text-sm uppercase">
                    {activeUmkm.name} ({activeUmkm.category})
                  </strong>
                  {umkmList.length === 1 && (
                    <span className="ml-2 font-mono text-[11px]">
                      (Terikat tetap pada akun Anda)
                    </span>
                  )}
                </div>

                {umkmList.length > 1 && !orderActive && (
                  <div>
                    {!confirmSwitchOpen ? (
                      <button
                        type="button"
                        onClick={() => setConfirmSwitchOpen(true)}
                        className="border border-black bg-white px-2.5 py-1 text-[11px] font-bold hover:bg-neutral-200"
                      >
                        Ganti Unit Terminal...
                      </button>
                    ) : (
                      <div className="flex flex-wrap items-center gap-1.5 border border-black bg-white p-1.5 text-xs">
                        <span className="font-bold">Yakin pindah unit?</span>
                        <select
                          value={pendingSelectUmkmId || activeUmkm.id}
                          onChange={(e) => setPendingSelectUmkmId(e.target.value)}
                          className="border border-black px-2 py-0.5 text-xs"
                        >
                          {umkmList.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => {
                            if (pendingSelectUmkmId) setLockedUmkmId(pendingSelectUmkmId)
                            setConfirmSwitchOpen(false)
                          }}
                          className="border border-black bg-black px-2 py-0.5 text-[11px] font-bold text-white"
                        >
                          Ya, Kunci Baru
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmSwitchOpen(false)}
                          className="border border-black px-2 py-0.5 text-[11px]"
                        >
                          Batal
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Panel PIN Koneksi Layar Santri (/layar-santri) */}
              {terminal && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-black pt-3 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`border border-black px-2 py-0.5 font-mono text-[11px] font-bold ${
                        terminal.paired ? 'bg-black text-white' : 'bg-white text-black'
                      }`}
                    >
                      {terminal.paired ? 'LAYAR SANTRI TERHUBUNG' : 'LAYAR SANTRI BELUM TERHUBUNG'}
                    </span>
                    {!terminal.paired && terminal.pairingPin && (
                      <span>
                        PIN Hubungkan ke <code>/layar-santri</code>:{' '}
                        <strong className="border border-black bg-white px-2 py-0.5 font-mono text-base tracking-widest">
                          {terminal.pairingPin}
                        </strong>
                      </span>
                    )}
                    {terminal.paired && (
                      <span>Perangkat iPad / Monitor ke-2 aktif menerima tagihan secara langsung.</span>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={handleGeneratePin}
                      className="border border-black bg-white px-2.5 py-1 font-bold hover:bg-neutral-200"
                    >
                      {terminal.paired ? 'Putus & Buat PIN Baru' : 'Generate PIN Baru'}
                    </button>
                    {terminal.paired && (
                      <button
                        type="button"
                        onClick={handleDisconnectDisplay}
                        className="border border-black px-2.5 py-1 font-bold hover:bg-neutral-200"
                      >
                        Putuskan Layar
                      </button>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {canOperateCashier && activeUmkm && (
        <div className="grid gap-6 md:grid-cols-2">
          {/* Kolom Kiri: Input Harga + Filter Kelas & Pencarian Nama Santri */}
          <section className="border-2 border-black p-4 space-y-4">
            <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
              1. Harga & Cari Nama Santri
            </h3>

            <div>
              <label className="block text-xs font-bold uppercase">Total Belanja (Rp)</label>
              <input
                type="number"
                min={500}
                step={500}
                required
                disabled={orderActive}
                value={amountRupiah}
                onChange={(e) => setAmountRupiah(e.target.value)}
                className="mt-1 w-full border border-black px-3 py-2 font-mono text-lg font-bold disabled:bg-neutral-100"
              />
              {!orderActive && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {[2000, 5000, 10000, 15000, 20000].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setAmountRupiah(String(preset))}
                      className="border border-black px-2 py-0.5 font-mono text-xs hover:bg-neutral-200"
                    >
                      {formatRupiah(preset)}
                    </button>
                  ))}
                </div>
              )}
              <p className="mt-1 text-[11px]">
                Keterangan dicatat otomatis: <strong>Transaksi di {activeUmkm.name}</strong>
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2 border-t border-black pt-3">
              <div>
                <label className="block text-xs font-bold uppercase">Filter Kelas</label>
                <select
                  disabled={orderActive}
                  value={lookupClassId}
                  onChange={(e) => setLookupClassId(e.target.value)}
                  className="mt-1 w-full border border-black px-2 py-1.5 text-sm disabled:bg-neutral-100"
                >
                  <option value="">Pilih Kelas</option>
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold uppercase">Ketik Nama Santri</label>
                <input
                  type="text"
                  disabled={orderActive}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Contoh: Ahmad / Andi"
                  className="mt-1 w-full border border-black px-2 py-1.5 text-sm disabled:bg-neutral-100"
                />
              </div>
            </div>

            {!orderActive && (
              <div className="space-y-1.5">
                <div className="text-xs font-bold uppercase">
                  Pilih Santri ({searchResults.length} ditemukan di kelas ini):
                </div>
                <div className="max-h-64 overflow-y-auto border border-black divide-y divide-black">
                  {searchResults.length === 0 && (
                    <div className="p-3 text-xs text-center">
                      Tidak ada nama santri yang cocok di kelas ini.
                    </div>
                  )}
                  {searchResults.map((stu) => (
                    <div
                      key={stu.id}
                      className="flex items-center justify-between gap-2 p-2 hover:bg-neutral-100"
                    >
                      <div className="flex items-center gap-2">
                        {isSafeImageUrl(stu.photoUrl) ? (
                          <img
                            src={stu.photoUrl}
                            alt={stu.fullName}
                            className="h-10 w-10 border border-black object-cover"
                          />
                        ) : (
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center border border-black bg-white font-mono text-[10px] font-bold">
                            FOTO
                          </div>
                        )}
                        <div className="text-xs">
                          <div className="font-bold">{stu.fullName}</div>
                          <div className="font-mono text-[11px]">
                            NIS {stu.nis} · {stu.className} · PIN: {stu.pinStatus}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleSelectAndLockStudent(stu)}
                        className="border border-black bg-black px-2.5 py-1.5 text-[11px] font-bold text-white shrink-0 hover:bg-neutral-800"
                      >
                        Kunci & Tampilkan
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Kolom Kanan: Preview Live Layar Santri + Penjualan Tunai Non-Santri (Dropdown) */}
          <div className="space-y-6">
            <section className="border-2 border-black p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black pb-2">
                <h3 className="text-sm font-bold uppercase">
                  2. Preview Layar Santri (Sinkron Real-Time)
                </h3>
                <span className="border border-black px-2 py-0.5 font-mono text-[10px] font-bold">
                  {terminal?.status ?? 'IDLE'}
                </span>
              </div>

              {(!terminal || terminal.status === 'IDLE') && (
                <p className="mt-3 text-xs">
                  Isi harga belanja lalu klik <strong>Kunci & Tampilkan</strong> pada nama santri di
                  kiri. Layar Santri (di iPad/monitor ke-2 maupun preview ini) akan langsung
                  menampilkan konfirmasi pembayaran.
                </p>
              )}

              {terminal?.status === 'AWAITING_PIN' &&
                terminal.student &&
                terminal.amountRupiah !== null && (
                  <div className="mt-3 space-y-3">
                    <div className="flex items-center gap-3 border border-black p-3 bg-neutral-100">
                      {isSafeImageUrl(terminal.student.photoUrl) ? (
                        <img
                          src={terminal.student.photoUrl}
                          alt={terminal.student.fullName}
                          className="h-14 w-14 border border-black object-cover"
                        />
                      ) : (
                        <div className="flex h-14 w-14 shrink-0 flex-col items-center justify-center border border-black bg-white font-mono text-[10px] font-bold">
                          <span>FOTO</span>
                          <span>SANTRI</span>
                        </div>
                      )}
                      <div className="text-xs space-y-0.5">
                        <div className="text-sm font-bold">{terminal.student.fullName}</div>
                        <div className="font-mono">
                          {terminal.student.className} · NIS {terminal.student.nis}
                        </div>
                        <div className="font-mono">
                          Status: <strong>{terminal.student.status}</strong> | PIN:{' '}
                          <strong>{terminal.student.pinStatus}</strong>
                        </div>
                        <div className="font-mono">
                          Sisa Jatah Harian:{' '}
                          <strong>
                            {formatRupiah(terminal.student.remainingDailyLimitRupiah)}
                          </strong>
                        </div>
                      </div>
                    </div>

                    <div className="border-2 border-black p-3 text-center">
                      <div className="text-[11px] font-bold uppercase">
                        Ditampilkan di Layar Santri ({activeUmkm.name})
                      </div>
                      <div className="mt-1 font-mono text-2xl font-bold">
                        {formatRupiah(terminal.amountRupiah)}
                      </div>
                      {terminal.amountRupiah > largeThreshold && (
                        <div className="mt-1 border border-black bg-neutral-100 px-2 py-0.5 text-[11px] font-bold">
                          PERHATIAN: Transaksi besar (di atas {formatRupiah(largeThreshold)})
                        </div>
                      )}
                    </div>

                    {terminal.lastError && (
                      <div className="border border-black bg-neutral-100 p-2 text-xs font-bold">
                        Respon Layar Santri: {terminal.lastError}
                      </div>
                    )}

                    {terminal.paired ? (
                      <div className="border border-black bg-neutral-100 p-2 text-xs">
                        <strong>Menunggu santri menekan PIN di Layar Santri (`/layar-santri`)...</strong>
                      </div>
                    ) : null}

                    {/* Opsi cadangan: kasir dapat tetap memproses PIN langsung dari layar ini jika belum pakai iPad/monitor ke-2 */}
                    {terminal.student.pinStatus === 'AKTIF' &&
                    terminal.student.status === 'AKTIF' ? (
                      <form onSubmit={handleFallbackCheckout} className="space-y-2 border-t border-black pt-3">
                        <label className="block text-[11px] font-bold uppercase">
                          {terminal.paired
                            ? 'Atau masukkan PIN di sini (opsional jika santri kesulitan di layar terpisah):'
                            : 'Masukkan PIN 4-Digit Santri (Mode 1 Layar):'}
                        </label>
                        <div className="flex gap-2">
                          <input
                            type="password"
                            inputMode="numeric"
                            pattern="\d{4}"
                            maxLength={4}
                            required
                            value={fallbackPin}
                            onChange={(e) =>
                              setFallbackPin(e.target.value.replace(/\D/g, '').slice(0, 4))
                            }
                            placeholder="••••"
                            className="w-32 border border-black px-3 py-1.5 text-center font-mono text-lg tracking-widest"
                          />
                          <button
                            type="submit"
                            className="flex-1 border border-black bg-black px-3 py-1.5 text-xs font-bold text-white"
                          >
                            Bayar Sekarang
                          </button>
                          <button
                            type="button"
                            onClick={handleCancelOrResetOrder}
                            className="border border-black px-3 py-1.5 text-xs font-bold hover:bg-neutral-200"
                          >
                            Batalkan
                          </button>
                        </div>
                      </form>
                    ) : (
                      <button
                        type="button"
                        onClick={handleCancelOrResetOrder}
                        className="border border-black px-3 py-1.5 text-xs font-bold"
                      >
                        Kembali / Pilih Santri Lain
                      </button>
                    )}
                  </div>
                )}

              {terminal?.status === 'PAID' && terminal.lastReceipt && (
                <div className="mt-3 border border-black bg-neutral-100 p-3 text-xs space-y-2">
                  <div className="font-bold uppercase">
                    Pembayaran Selesai — Struk {terminal.lastReceipt.receiptNo}
                  </div>
                  <div>Santri: {terminal.lastReceipt.studentName}</div>
                  <div>Nominal Terpotong: {formatRupiah(terminal.lastReceipt.amountRupiah)}</div>
                  <div>
                    Sisa Saldo Dompet: {formatRupiah(terminal.lastReceipt.remainingBalanceRupiah)}
                  </div>
                  <div>
                    Sisa Batas Harian: {formatRupiah(terminal.lastReceipt.remainingDailyLimitRupiah)}
                  </div>
                  <button
                    type="button"
                    onClick={handleCancelOrResetOrder}
                    className="border border-black bg-black px-3 py-1.5 text-xs font-bold text-white"
                  >
                    Siapkan Layar untuk Santri Berikutnya
                  </button>
                </div>
              )}
            </section>

            {/* Penjualan Tunai Non-Santri dengan Select Option (tanpa ketik) */}
            <section className="border border-black p-4">
              <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
                Catat Penjualan Tunai Non-Santri ({activeUmkm.name})
              </h3>
              <p className="mt-1 text-xs">
                Pilih kategori pembeli langsung tanpa mengetik. Tidak menyentuh saldo dompet santri.
              </p>
              <form onSubmit={handleRecordCashSale} className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                <input
                  type="number"
                  min={500}
                  step={500}
                  required
                  placeholder="Nominal (Rp)"
                  value={cashAmount}
                  onChange={(e) => setCashAmount(e.target.value)}
                  className="border border-black px-2 py-1.5 font-mono text-xs"
                />
                <select
                  value={cashBuyerCategory}
                  onChange={(e) => setCashBuyerCategory(e.target.value as CashBuyerCategory)}
                  className="border border-black px-2 py-1.5 text-xs"
                >
                  {CASH_BUYER_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  className="border border-black bg-black px-3 py-1.5 text-xs font-bold text-white"
                >
                  Catat Tunai
                </button>
              </form>
            </section>
          </div>
        </div>
      )}

      {/* Riwayat Transaksi POS Santri & Tombol Void 5 Menit */}
      {summary && (
        <section className="border border-black p-4">
          <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
            Riwayat Transaksi Santri di UMKM ({summary.transactions.length})
          </h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full border-collapse border border-black text-xs">
              <thead>
                <tr className="border-b border-black bg-neutral-100">
                  <th className="border-r border-black p-2 text-left">Waktu (WIB)</th>
                  <th className="border-r border-black p-2 text-left">Struk & Keterangan</th>
                  <th className="border-r border-black p-2 text-left">Santri</th>
                  <th className="border-r border-black p-2 text-right">Nominal</th>
                  <th className="border-r border-black p-2 text-left">Status</th>
                  <th className="p-2 text-left">Pembatalan Cepat (≤ 5 Menit)</th>
                </tr>
              </thead>
              <tbody>
                {summary.transactions.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-3 text-center">
                      Belum ada transaksi belanja santri.
                    </td>
                  </tr>
                )}
                {summary.transactions.map((tx) => (
                  <tr key={tx.id} className="border-b border-black">
                    <td className="border-r border-black p-2 font-mono">{formatWib(tx.createdAt)}</td>
                    <td className="border-r border-black p-2">
                      <div className="font-mono font-bold">{tx.receiptNo}</div>
                      <div>{tx.itemNote || `Transaksi di ${tx.umkmName}`}</div>
                    </td>
                    <td className="border-r border-black p-2">
                      <strong>{tx.studentName}</strong> ({tx.studentNis})
                      <div className="text-[11px]">{tx.className}</div>
                    </td>
                    <td className="border-r border-black p-2 text-right font-mono font-bold">
                      {formatRupiah(tx.amountRupiah)}
                    </td>
                    <td className="border-r border-black p-2 font-mono">
                      <div className="font-bold">{tx.status}</div>
                      {tx.voidReason && (
                        <div className="text-[11px]">Alasan: {tx.voidReason}</div>
                      )}
                    </td>
                    <td className="p-2">
                      {canOperateCashier && tx.canVoidNow ? (
                        <div className="flex flex-wrap gap-1">
                          <input
                            type="text"
                            placeholder="Alasan batal"
                            value={voidReasons[tx.id] ?? ''}
                            onChange={(e) =>
                              setVoidReasons((prev) => ({ ...prev, [tx.id]: e.target.value }))
                            }
                            className="border border-black px-1.5 py-0.5 text-[11px]"
                          />
                          <button
                            type="button"
                            onClick={() => handleVoid(tx.id)}
                            className="border border-black bg-black px-2 py-0.5 text-[11px] font-bold text-white"
                          >
                            Batalkan (Void)
                          </button>
                        </div>
                      ) : (
                        <span className="font-mono text-[11px]">
                          {tx.status === 'DIBATALKAN' ? 'Sudah dibatalkan' : 'Batas 5 menit lewat'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  )
}
