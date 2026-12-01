import { useEffect, useState } from 'react'
import {
  CASH_BUYER_CATEGORIES,
  formatRupiah,
  formatWib,
  type CashBuyerCategory,
  type UmkmTxStatus,
} from '@pondok/shared'
import { apiFetch, type PublicUser } from '../api.ts'
import { authenticateStudentPasskey, isWebAuthnSupported } from '../biometric.ts'
import { isSafeStudentImageUrl as isSafeImageUrl } from '../photo.ts'
import {
  buildStudentReceiptPayload,
  isWebSerialSupported,
  printEscPosWebSerial,
  printThermalViaIframe,
  type PrintableReceipt,
  type ThermalPaperWidth,
} from '../receiptPrint.ts'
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
  hasBiometric?: boolean
  failedAttempts: number
  dailyLimitRupiah: number
  spentTodayRupiah: number
  remainingDailyLimitRupiah: number
}

interface ShiftCloseRow {
  id: string
  umkmId: string
  umkmName: string
  shiftDateWib: string
  closedByName: string
  studentSalesCount: number
  studentSalesRupiah: number
  voidCount: number
  cashSalesCount: number
  expectedCashRupiah: number
  actualCashRupiah: number
  discrepancyRupiah: number
  note: string | null
  closedAt: string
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
  shiftCloses?: ShiftCloseRow[]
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
  const [cashierBioToken, setCashierBioToken] = useState('')

  // Pengaturan Cetak Struk Thermal (58mm / 80mm + privasi saldo)
  const [paperWidth, setPaperWidth] = useState<ThermalPaperWidth>('58mm')
  const [showBalanceOnReceipt, setShowBalanceOnReceipt] = useState(true)
  const [lastCashReceipt, setLastCashReceipt] = useState<PrintableReceipt | null>(null)

  // Tutup Shift Kasir
  const [actualCashInput, setActualCashInput] = useState('')
  const [shiftNote, setShiftNote] = useState('')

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

  async function handlePrint(receipt: PrintableReceipt, directEscPos = false) {
    setErr(null)
    if (!directEscPos) {
      printThermalViaIframe(receipt, paperWidth)
      return
    }
    try {
      await printEscPosWebSerial(receipt, paperWidth)
      setMsg(`Struk ${receipt.receiptNo} terkirim langsung ke printer thermal ESC/POS.`)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengirim ke printer ESC/POS')
    }
  }

  async function handleCashierPasskeyCheckout() {
    if (!activeUmkm || !terminal?.student || terminal.amountRupiah === null) return
    const passkeys = (terminal.student.biometricMethods ?? []).filter(
      (b) => b.method === 'WEBAUTHN_PASSKEY',
    )
    if (passkeys.length === 0) return
    setMsg(null)
    setErr(null)
    try {
      const ch = await apiFetch<{ challengeId: string; challenge: string }>(
        '/api/pos/terminal/biometric-challenge',
        { method: 'POST', body: JSON.stringify({ umkmId: activeUmkm.id }) },
      )
      const assertion = await authenticateStudentPasskey({
        challengeBase64Url: ch.challenge,
        credentialIds: passkeys.map((p) => p.credentialId),
      })
      const res = await apiFetch<{
        transaction: { receiptNo: string; amountRupiah: number }
      }>('/api/pos/checkout-biometric', {
        method: 'POST',
        body: JSON.stringify({
          umkmId: activeUmkm.id,
          studentId: terminal.student.id,
          amountRupiah: terminal.amountRupiah,
          challengeId: ch.challengeId,
          credentialId: assertion.credentialId,
          clientDataJsonBase64: assertion.clientDataJsonBase64,
          authenticatorDataBase64: assertion.authenticatorDataBase64,
          signatureBase64: assertion.signatureBase64,
          idempotencyKey: `pos_bio_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        }),
      })
      setMsg(
        `Pembayaran biometrik berhasil! Struk ${res.transaction.receiptNo} — ${formatRupiah(res.transaction.amountRupiah)}`,
      )
      await loadSummaryAndMeta()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Pembayaran biometrik gagal')
    }
  }

  async function handleCashierHardwareBioCheckout(e: React.FormEvent) {
    e.preventDefault()
    const token = cashierBioToken.trim()
    if (!token || !activeUmkm || !terminal?.student || terminal.amountRupiah === null) return
    const hw = (terminal.student.biometricMethods ?? []).find(
      (b) => b.method !== 'WEBAUTHN_PASSKEY',
    )
    setMsg(null)
    setErr(null)
    try {
      const ch = await apiFetch<{ challengeId: string; challenge: string }>(
        '/api/pos/terminal/biometric-challenge',
        { method: 'POST', body: JSON.stringify({ umkmId: activeUmkm.id }) },
      )
      const res = await apiFetch<{
        transaction: { receiptNo: string; amountRupiah: number }
      }>('/api/pos/checkout-biometric', {
        method: 'POST',
        body: JSON.stringify({
          umkmId: activeUmkm.id,
          studentId: terminal.student.id,
          amountRupiah: terminal.amountRupiah,
          challengeId: ch.challengeId,
          credentialId: hw?.credentialId || token,
          tokenSecret: token,
          idempotencyKey: `pos_hw_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        }),
      })
      setMsg(
        `Pembayaran kartu/scanner berhasil! Struk ${res.transaction.receiptNo} — ${formatRupiah(res.transaction.amountRupiah)}`,
      )
      setCashierBioToken('')
      await loadSummaryAndMeta()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Pembayaran kartu/scanner gagal')
      setCashierBioToken('')
    }
  }

  async function handleRecordCashSale(e: React.FormEvent) {
    e.preventDefault()
    if (!activeUmkm) return
    setMsg(null)
    setErr(null)
    const numericCash = Number(cashAmount)
    try {
      const res = await apiFetch<{ cashSale: { id: string; createdAt: string } }>(
        '/api/pos/cash-sales',
        {
          method: 'POST',
          body: JSON.stringify({
            umkmId: activeUmkm.id,
            amountRupiah: numericCash,
            note: `Tunai Non-Santri: ${cashBuyerCategory}`,
          }),
        },
      )
      const cashReceiptNo = `TUNAI-${res.cashSale.createdAt.slice(0, 10).replace(/-/g, '')}-${res.cashSale.id.slice(-6).toUpperCase()}`
      setLastCashReceipt({
        kind: 'TUNAI_NON_SANTRI',
        receiptNo: cashReceiptNo,
        umkmName: activeUmkm.name,
        timestampIso: res.cashSale.createdAt,
        title: 'PONDOK TRX — STRUK TUNAI',
        subtitle: activeUmkm.name,
        lines: [
          { label: 'No. Struk', value: cashReceiptNo, bold: true },
          { label: 'Waktu', value: formatWib(res.cashSale.createdAt) },
          { label: 'Kategori', value: cashBuyerCategory, bold: true },
        ],
        totalLabel: 'TOTAL TUNAI',
        totalAmountRupiah: numericCash,
        statusBadge: 'LUNAS (TUNAI)',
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

  async function handleCloseShift(e: React.FormEvent) {
    e.preventDefault()
    if (!activeUmkm) return
    setMsg(null)
    setErr(null)
    try {
      const res = await apiFetch<{ shiftClose: ShiftCloseRow }>('/api/pos/shift-close', {
        method: 'POST',
        body: JSON.stringify({
          umkmId: activeUmkm.id,
          actualCashRupiah: Number(actualCashInput),
          note: shiftNote.trim() || undefined,
        }),
      })
      setMsg(
        `Tutup shift ${activeUmkm.name} tersimpan. Selisih kas fisik: ${formatRupiah(res.shiftClose.discrepancyRupiah)}`,
      )
      setActualCashInput('')
      setShiftNote('')
      await loadSummaryAndMeta()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menutup shift kasir')
    }
  }

  function printShiftReport(sc: ShiftCloseRow) {
    printThermalViaIframe(
      {
        kind: 'TUTUP_SHIFT',
        receiptNo: `SHIFT-${sc.shiftDateWib}-${sc.id.slice(-4).toUpperCase()}`,
        umkmName: sc.umkmName,
        timestampIso: sc.closedAt,
        title: 'PONDOK TRX — TUTUP SHIFT KASIR',
        subtitle: sc.umkmName,
        lines: [
          { label: 'Tanggal WIB', value: sc.shiftDateWib, bold: true },
          { label: 'Kasir', value: sc.closedByName },
          { label: 'Belanja Santri', value: `${sc.studentSalesCount}x (${formatRupiah(sc.studentSalesRupiah)})` },
          { label: 'Transaksi Void', value: `${sc.voidCount}x` },
          { label: 'Tunai Non-Santri', value: `${sc.cashSalesCount}x (${formatRupiah(sc.expectedCashRupiah)})` },
          { label: 'Kas Fisik Laci', value: formatRupiah(sc.actualCashRupiah), bold: true },
          { label: 'Selisih Kas', value: formatRupiah(sc.discrepancyRupiah), bold: true },
        ],
        totalLabel: 'OMZET HARI INI',
        totalAmountRupiah: sc.studentSalesRupiah + sc.expectedCashRupiah,
        statusBadge: sc.discrepancyRupiah === 0 ? 'KAS COCOK' : 'ADA SELISIH',
        footnote: sc.note ?? undefined,
      },
      paperWidth,
    )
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

      {/* Pengaturan Printer Struk Thermal */}
      <section className="flex flex-wrap items-center justify-between gap-3 border border-black px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <strong>Printer Struk Thermal:</strong>
          <label className="flex items-center gap-1">
            Lebar Kertas:
            <select
              value={paperWidth}
              onChange={(e) => setPaperWidth(e.target.value as ThermalPaperWidth)}
              className="border border-black bg-white px-2 py-0.5 font-mono text-xs"
            >
              <option value="58mm">58mm (Mini Thermal)</option>
              <option value="80mm">80mm (Kasir Lebar)</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={showBalanceOnReceipt}
              onChange={(e) => setShowBalanceOnReceipt(e.target.checked)}
            />
            Tampilkan sisa saldo santri di struk
          </label>
        </div>
        <span className="font-mono text-[11px]">
          {isWebSerialSupported()
            ? 'ESC/POS WebSerial Langsung: Siap (Chrome/Edge)'
            : 'Mode Cetak Standar Browser (58mm/80mm)'}
        </span>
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
                            {stu.hasBiometric ? ' · Biometrik: AKTIF' : ''}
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

                    {/* Opsi cadangan di kasir: PIN atau Scanner Biometrik/RFID USB */}
                    {terminal.student.status === 'AKTIF' ? (
                      <div className="space-y-3 border-t border-black pt-3">
                        {terminal.student.pinStatus === 'AKTIF' && (
                          <form onSubmit={handleFallbackCheckout} className="space-y-2">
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
                                Bayar Pakai PIN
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
                        )}

                        {(terminal.student.biometricMethods?.length ?? 0) > 0 && (
                          <div className="border border-black bg-neutral-100 p-2.5 space-y-2">
                            <div className="text-[11px] font-bold uppercase">
                              Atau Bayar Langsung via Biometrik Kasir:
                            </div>
                            {terminal.student.biometricMethods!.some(
                              (b) => b.method === 'WEBAUTHN_PASSKEY',
                            ) &&
                              isWebAuthnSupported() && (
                                <button
                                  type="button"
                                  onClick={() => void handleCashierPasskeyCheckout()}
                                  className="w-full border border-black bg-white px-3 py-1.5 text-xs font-bold hover:bg-neutral-200"
                                >
                                  Scan Sidik Jari / Passkey di Perangkat Kasir
                                </button>
                              )}
                            {terminal.student.biometricMethods!.some(
                              (b) => b.method !== 'WEBAUTHN_PASSKEY',
                            ) && (
                              <form onSubmit={handleCashierHardwareBioCheckout} className="flex gap-2">
                                <input
                                  type="password"
                                  value={cashierBioToken}
                                  onChange={(e) => setCashierBioToken(e.target.value)}
                                  placeholder="Tap Kartu RFID / USB Fingerprint..."
                                  className="flex-1 border border-black bg-white px-2 py-1 font-mono text-xs"
                                />
                                <button
                                  type="submit"
                                  disabled={!cashierBioToken.trim()}
                                  className="border border-black bg-black px-3 py-1 text-xs font-bold text-white disabled:opacity-40"
                                >
                                  Bayar Biometrik
                                </button>
                              </form>
                            )}
                          </div>
                        )}
                      </div>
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
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() =>
                        void handlePrint(
                          buildStudentReceiptPayload({
                            receiptNo: terminal.lastReceipt!.receiptNo,
                            umkmName: activeUmkm.name,
                            studentName: terminal.lastReceipt!.studentName,
                            studentNis: terminal.student?.nis,
                            className: terminal.student?.className,
                            amountRupiah: terminal.lastReceipt!.amountRupiah,
                            status: 'SELESAI',
                            remainingBalanceRupiah: terminal.lastReceipt!.remainingBalanceRupiah,
                            remainingDailyLimitRupiah:
                              terminal.lastReceipt!.remainingDailyLimitRupiah,
                            showBalance: showBalanceOnReceipt,
                          }),
                          false,
                        )
                      }
                      className="border border-black bg-white px-3 py-1.5 text-xs font-bold hover:bg-neutral-200"
                    >
                      Cetak Struk ({paperWidth})
                    </button>
                    {isWebSerialSupported() && (
                      <button
                        type="button"
                        onClick={() =>
                          void handlePrint(
                            buildStudentReceiptPayload({
                              receiptNo: terminal.lastReceipt!.receiptNo,
                              umkmName: activeUmkm.name,
                              studentName: terminal.lastReceipt!.studentName,
                              studentNis: terminal.student?.nis,
                              className: terminal.student?.className,
                              amountRupiah: terminal.lastReceipt!.amountRupiah,
                              status: 'SELESAI',
                              remainingBalanceRupiah: terminal.lastReceipt!.remainingBalanceRupiah,
                              remainingDailyLimitRupiah:
                                terminal.lastReceipt!.remainingDailyLimitRupiah,
                              showBalance: showBalanceOnReceipt,
                            }),
                            true,
                          )
                        }
                        className="border border-black bg-white px-3 py-1.5 text-xs font-bold hover:bg-neutral-200"
                      >
                        ESC/POS Langsung
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleCancelOrResetOrder}
                      className="border border-black bg-black px-3 py-1.5 text-xs font-bold text-white"
                    >
                      Siapkan Layar untuk Santri Berikutnya
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* Penjualan Tunai Non-Santri dengan Select Option (tanpa ketik) */}
            <section className="border border-black p-4 space-y-3">
              <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
                Catat Penjualan Tunai Non-Santri ({activeUmkm.name})
              </h3>
              <p className="text-xs">
                Pilih kategori pembeli langsung tanpa mengetik. Tidak menyentuh saldo dompet santri.
              </p>
              <form onSubmit={handleRecordCashSale} className="grid grid-cols-1 gap-2 sm:grid-cols-3">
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
              {lastCashReceipt && (
                <div className="flex flex-wrap items-center justify-between gap-2 border border-black bg-neutral-100 p-2 text-xs">
                  <span className="font-mono font-bold">{lastCashReceipt.receiptNo}</span>
                  <button
                    type="button"
                    onClick={() => void handlePrint(lastCashReceipt, false)}
                    className="border border-black bg-white px-2.5 py-1 text-[11px] font-bold hover:bg-neutral-200"
                  >
                    Cetak Struk Tunai ({paperWidth})
                  </button>
                </div>
              )}
            </section>

            {/* Tutup Shift / Tutup Hari Kasir */}
            <section className="border border-black p-4 space-y-3">
              <div className="border-b border-black pb-2">
                <h3 className="text-sm font-bold uppercase">
                  Tutup Shift / Rekap Hari Ini ({activeUmkm.name})
                </h3>
                <p className="text-[11px]">
                  Klik Tutup Shift hanya saat warung benar-benar tutup di malam hari. Pencairan
                  saldo ke loket tetap bisa diajukan kapan saja tanpa Tutup Shift.
                </p>
              </div>
              <form onSubmit={handleCloseShift} className="space-y-2.5">
                <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                  <div>
                    <label
                      htmlFor="tutup-shift-kas"
                      className="mb-1 block text-[11px] font-bold uppercase"
                    >
                      Kas Fisik Tunai di Laci (Rp)
                    </label>
                    <input
                      id="tutup-shift-kas"
                      type="number"
                      min={0}
                      required
                      placeholder="Contoh: 150000"
                      value={actualCashInput}
                      onChange={(e) => setActualCashInput(e.target.value)}
                      className="w-full border border-black px-2.5 py-2 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="tutup-shift-catatan"
                      className="mb-1 block text-[11px] font-bold uppercase"
                    >
                      Catatan Serah Terima (Opsional)
                    </label>
                    <input
                      id="tutup-shift-catatan"
                      type="text"
                      placeholder="Mis. Uang laci sudah cocok"
                      value={shiftNote}
                      onChange={(e) => setShiftNote(e.target.value)}
                      className="w-full border border-black px-2.5 py-2 text-xs"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  className="w-full border border-black bg-black px-3 py-2 text-xs font-bold text-white hover:bg-neutral-800"
                >
                  Simpan Tutup Shift
                </button>
              </form>
            </section>
          </div>
        </div>
      )}

      {/* Riwayat Transaksi POS Santri & Tombol Cetak + Void 5 Menit */}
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
                  <th className="border-r border-black p-2 text-left">Cetak Struk</th>
                  <th className="p-2 text-left">Pembatalan Cepat (≤ 5 Menit)</th>
                </tr>
              </thead>
              <tbody>
                {summary.transactions.length === 0 && (
                  <tr>
                    <td colSpan={7} className="p-3 text-center">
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
                    <td className="border-r border-black p-2">
                      <button
                        type="button"
                        onClick={() =>
                          void handlePrint(
                            buildStudentReceiptPayload({
                              receiptNo: tx.receiptNo,
                              umkmName: tx.umkmName,
                              studentName: tx.studentName,
                              studentNis: tx.studentNis,
                              className: tx.className,
                              amountRupiah: tx.amountRupiah,
                              status: tx.status,
                              showBalance: false,
                              createdAt: tx.createdAt,
                            }),
                            false,
                          )
                        }
                        className="border border-black bg-white px-2 py-0.5 text-[11px] font-bold hover:bg-neutral-200"
                      >
                        Cetak ({paperWidth})
                      </button>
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

      {/* Riwayat Tutup Shift Kasir */}
      {summary?.shiftCloses && summary.shiftCloses.length > 0 && (
        <section className="border border-black p-4">
          <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
            Riwayat Tutup Shift Kasir ({summary.shiftCloses.length})
          </h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full border-collapse border border-black text-xs">
              <thead>
                <tr className="border-b border-black bg-neutral-100">
                  <th className="border-r border-black p-2 text-left">Tanggal / Waktu</th>
                  <th className="border-r border-black p-2 text-left">Unit UMKM & Kasir</th>
                  <th className="border-r border-black p-2 text-right">Omzet Santri</th>
                  <th className="border-r border-black p-2 text-right">Tunai Sistem</th>
                  <th className="border-r border-black p-2 text-right">Tunai Fisik Laci</th>
                  <th className="border-r border-black p-2 text-right">Selisih</th>
                  <th className="p-2 text-left">Cetak</th>
                </tr>
              </thead>
              <tbody>
                {summary.shiftCloses.map((sc) => (
                  <tr key={sc.id} className="border-b border-black">
                    <td className="border-r border-black p-2 font-mono">
                      <div>{sc.shiftDateWib}</div>
                      <div className="text-[11px]">{formatWib(sc.closedAt)}</div>
                    </td>
                    <td className="border-r border-black p-2">
                      <strong>{sc.umkmName}</strong>
                      <div className="text-[11px]">{sc.closedByName}</div>
                    </td>
                    <td className="border-r border-black p-2 text-right font-mono">
                      {formatRupiah(sc.studentSalesRupiah)} ({sc.studentSalesCount}x)
                    </td>
                    <td className="border-r border-black p-2 text-right font-mono">
                      {formatRupiah(sc.expectedCashRupiah)}
                    </td>
                    <td className="border-r border-black p-2 text-right font-mono font-bold">
                      {formatRupiah(sc.actualCashRupiah)}
                    </td>
                    <td className="border-r border-black p-2 text-right font-mono font-bold">
                      {formatRupiah(sc.discrepancyRupiah)}
                    </td>
                    <td className="p-2">
                      <button
                        type="button"
                        onClick={() => printShiftReport(sc)}
                        className="border border-black bg-white px-2 py-0.5 text-[11px] font-bold hover:bg-neutral-200"
                      >
                        Cetak Rekap
                      </button>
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
