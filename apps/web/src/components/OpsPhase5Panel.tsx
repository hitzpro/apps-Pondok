import { useEffect, useState } from 'react'
import {
  BILL_CATEGORIES,
  formatRupiah,
  formatWib,
  type BillCategory,
  type BillPaymentChannel,
} from '@pondok/shared'
import { apiFetch, type PublicUser } from '../api.ts'

interface ExtendedPolicyData {
  pondokName: string
  pondokAddress: string
  defaultDailyLimitRupiah: number
  guardianMaxDailyLimitRupiah: number
  topupMakerCheckerThresholdRupiah: number
  largeTransactionThresholdRupiah: number
  cashSettlementExpiryMinutes: number
  autoDailyWaRecapEnabled: boolean
  dailyWaRecapHourWib: number
}

interface BillRow {
  id: string
  billNo: string
  studentId: string
  studentName: string
  studentNis: string
  className: string
  category: BillCategory
  title: string
  periodLabel: string
  amountRupiah: number
  dueDate: string
  status: 'BELUM_BAYAR' | 'LUNAS' | 'DIBATALKAN'
  paymentChannel: BillPaymentChannel | null
  walletBalanceRupiah: number
  createdAt: string
  paidAt: string | null
}

interface ClassOption {
  id: string
  name: string
}

interface StudentOption {
  id: string
  nis: string
  fullName: string
  classId: string
  className: string
  status: string
  walletBalanceRupiah: number
}

interface WorkerStatusResponse {
  workerEnabled: boolean
  persistenceMode: string
  waProvider: string
  waWebhookConfigured: boolean
  workerState: {
    lastRunAt: string | null
    lastDailyRecapWibDate: string | null
    totalSweptSettlements: number
    totalRetriedWa: number
  }
}

export function OpsPhase5Panel({ user }: { user: PublicUser }) {
  const [policy, setPolicy] = useState<ExtendedPolicyData | null>(null)
  const [collectedBalance, setCollectedBalance] = useState(0)
  const [bills, setBills] = useState<BillRow[]>([])
  const [classes, setClasses] = useState<ClassOption[]>([])
  const [students, setStudents] = useState<StudentOption[]>([])
  const [workerStatus, setWorkerStatus] = useState<WorkerStatusResponse | null>(null)

  // Form tagihan massal
  const [billCategory, setBillCategory] = useState<BillCategory>('SPP')
  const [billTitle, setBillTitle] = useState('SPP Bulanan Pondok')
  const [billPeriod, setBillPeriod] = useState(() => new Date().toISOString().slice(0, 7))
  const [billAmount, setBillAmount] = useState('150000')
  const [billDueDate, setBillDueDate] = useState(() => {
    const d = new Date()
    d.setDate(Math.min(28, d.getDate() + 10))
    return d.toISOString().slice(0, 10)
  })
  const [billClassId, setBillClassId] = useState('')

  // Form kenaikan kelas massal
  const [fromClassId, setFromClassId] = useState('')
  const [toClassId, setToClassId] = useState('')
  const [promoteNote, setPromoteNote] = useState('')

  // Form kelulusan / pengembalian saldo alumni
  const [gradStudentId, setGradStudentId] = useState('')
  const [gradStatus, setGradStatus] = useState<'LULUS' | 'KELUAR' | 'PINDAH'>('LULUS')
  const [gradChannel, setGradChannel] = useState<'KAS_PONDOK' | 'REKENING_BANK'>('KAS_PONDOK')
  const [gradReason, setGradReason] = useState('Tamat belajar / lulus tahun ajaran berjalan')

  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const isAdmin = user.role === 'ADMIN_KEUANGAN'
  const canEditPolicy = user.role === 'ADMIN_KEUANGAN' || user.role === 'PIMPINAN'
  const canManageBills = user.role === 'ADMIN_KEUANGAN' || user.role === 'STAF_KEUANGAN'
  const canOperateWorker = user.role === 'ADMIN_KEUANGAN' || user.role === 'OPERATOR_TEKNIS'

  async function loadAll() {
    try {
      const [polRes, billsRes, workerRes] = await Promise.all([
        apiFetch<{ policy: ExtendedPolicyData }>('/api/ops/policy'),
        canManageBills || user.role === 'PIMPINAN'
          ? apiFetch<{
              collectedBalanceRupiah: number
              bills: BillRow[]
              classes: ClassOption[]
              students: StudentOption[]
            }>('/api/ops/bills')
          : Promise.resolve({
              collectedBalanceRupiah: 0,
              bills: [],
              classes: [],
              students: [],
            }),
        user.role === 'ADMIN_KEUANGAN' ||
        user.role === 'PIMPINAN' ||
        user.role === 'OPERATOR_TEKNIS'
          ? apiFetch<WorkerStatusResponse>('/api/ops/worker-status')
          : Promise.resolve(null),
      ])

      setPolicy(polRes.policy)
      setCollectedBalance(billsRes.collectedBalanceRupiah)
      setBills(billsRes.bills)
      setClasses(billsRes.classes)
      setStudents(billsRes.students)
      setWorkerStatus(workerRes)

      if (!fromClassId && billsRes.classes[0]) setFromClassId(billsRes.classes[0].id)
      if (!toClassId && billsRes.classes[1]) setToClassId(billsRes.classes[1].id)
      const firstActive = billsRes.students.find((s) => s.status === 'AKTIF')
      if (!gradStudentId && firstActive) setGradStudentId(firstActive.id)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat modul operasional Fase 5')
    }
  }

  useEffect(() => {
    void loadAll()
  }, [user.id])

  async function handleSavePolicy(e: React.FormEvent) {
    e.preventDefault()
    if (!policy) return
    setMsg(null)
    setErr(null)
    setBusy(true)
    try {
      await apiFetch('/api/ops/policy', {
        method: 'PATCH',
        body: JSON.stringify(policy),
      })
      setMsg('Pengaturan kebijakan dinamis pondok berhasil disimpan.')
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menyimpan kebijakan pondok')
    } finally {
      setBusy(false)
    }
  }

  async function handleCreateBills(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    setErr(null)
    setBusy(true)
    try {
      const res = await apiFetch<{ createdCount: number }>('/api/ops/bills', {
        method: 'POST',
        body: JSON.stringify({
          category: billCategory,
          title: billTitle,
          periodLabel: billPeriod,
          amountRupiah: Number(billAmount),
          dueDate: billDueDate,
          targetClassId: billClassId || null,
        }),
      })
      setMsg(
        `Berhasil menerbitkan ${res.createdCount} tagihan (${billTitle}) dan antre notifikasi WA wali.`,
      )
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menerbitkan tagihan')
    } finally {
      setBusy(false)
    }
  }

  async function handlePayBill(billId: string, channel: BillPaymentChannel) {
    setMsg(null)
    setErr(null)
    setBusy(true)
    try {
      await apiFetch(`/api/ops/bills/${billId}/pay`, {
        method: 'POST',
        body: JSON.stringify({ channel }),
      })
      setMsg(`Tagihan berhasil dilunasi melalui ${channel}.`)
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal melunasi tagihan')
    } finally {
      setBusy(false)
    }
  }

  async function handleCancelBill(billId: string) {
    setMsg(null)
    setErr(null)
    setBusy(true)
    try {
      await apiFetch(`/api/ops/bills/${billId}/cancel`, {
        method: 'POST',
        body: JSON.stringify({}),
      })
      setMsg('Tagihan dibatalkan.')
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal membatalkan tagihan')
    } finally {
      setBusy(false)
    }
  }

  async function handlePromoteClass(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    setErr(null)
    setBusy(true)
    try {
      const res = await apiFetch<{
        movedCount: number
        fromClassName: string
        toClassName: string
      }>('/api/ops/promote-class', {
        method: 'POST',
        body: JSON.stringify({
          fromClassId,
          toClassId,
          note: promoteNote.trim() || undefined,
        }),
      })
      setPromoteNote('')
      setMsg(
        `Kenaikan kelas berhasil: ${res.movedCount} santri aktif dipindah dari ${res.fromClassName} ke ${res.toClassName}.`,
      )
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memproses kenaikan kelas massal')
    } finally {
      setBusy(false)
    }
  }

  async function handleGraduateStudent(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    setErr(null)
    setBusy(true)
    try {
      const res = await apiFetch<{
        studentName: string
        newStatus: string
        refundedRupiah: number
      }>('/api/ops/graduate-student', {
        method: 'POST',
        body: JSON.stringify({
          studentId: gradStudentId,
          newStatus: gradStatus,
          refundChannel: gradChannel,
          reason: gradReason,
        }),
      })
      setMsg(
        `Status ${res.studentName} diubah menjadi ${res.newStatus}. Sisa saldo sebesar ${formatRupiah(res.refundedRupiah)} telah dibersihkan/dikembalikan.`,
      )
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memproses kelulusan santri')
    } finally {
      setBusy(false)
    }
  }

  async function handleRunWorkerNow(forceDailyRecap: boolean) {
    setMsg(null)
    setErr(null)
    setBusy(true)
    try {
      const res = await apiFetch<{
        sweptSettlementCount: number
        dailyRecapQueuedCount: number
        waSentCount: number
        waRetriedCount: number
      }>('/api/ops/worker/run-now', {
        method: 'POST',
        body: JSON.stringify({ forceDailyRecap }),
      })
      setMsg(
        `Pemeliharaan selesai: ${res.sweptSettlementCount} settlement expired disapu, ${res.dailyRecapQueuedCount} rekap WA dibuat, ${res.waSentCount} WA terkirim (${res.waRetriedCount} retry).`,
      )
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menjalankan worker pemeliharaan')
    } finally {
      setBusy(false)
    }
  }

  async function handleDownloadBackup() {
    setMsg(null)
    setErr(null)
    try {
      const data = await apiFetch<{ exportedAt: string; snapshot: unknown }>(
        '/api/ops/backup-snapshot',
      )
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: 'application/json;charset=utf-8;',
      })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `pondok-trx-backup-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      setMsg('Backup snapshot JSON berhasil diunduh.')
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengunduh backup JSON')
    }
  }

  const activeStudents = students.filter((s) => s.status === 'AKTIF')

  return (
    <div className="space-y-6">
      {msg && <div className="border border-black bg-neutral-100 p-3 text-sm">{msg}</div>}
      {err && <div className="border border-black bg-neutral-100 p-3 text-sm font-bold">{err}</div>}

      {/* 1. Kebijakan Dinamis Pondok */}
      {policy && (
        <section className="border border-black p-4 space-y-3 text-xs">
          <h2 className="border-b border-black pb-2 text-sm font-bold uppercase">
            1. Kebijakan Dinamis Pondok & Operasional (Fase 5)
          </h2>
          <form onSubmit={handleSavePolicy} className="grid gap-3 md:grid-cols-3">
            <div>
              <label className="mb-1 block font-bold">Nama Pondok (Struk & WA)</label>
              <input
                type="text"
                disabled={!canEditPolicy}
                required
                value={policy.pondokName}
                onChange={(e) => setPolicy({ ...policy, pondokName: e.target.value })}
                className="w-full border border-black px-2 py-1.5"
              />
            </div>
            <div className="md:col-span-2">
              <label className="mb-1 block font-bold">Alamat / Keterangan Pondok</label>
              <input
                type="text"
                disabled={!canEditPolicy}
                required
                value={policy.pondokAddress}
                onChange={(e) => setPolicy({ ...policy, pondokAddress: e.target.value })}
                className="w-full border border-black px-2 py-1.5"
              />
            </div>
            <div>
              <label className="mb-1 block font-bold">Batas Jajan Harian Default (Rp)</label>
              <input
                type="number"
                min={1000}
                disabled={!canEditPolicy}
                value={policy.defaultDailyLimitRupiah}
                onChange={(e) =>
                  setPolicy({ ...policy, defaultDailyLimitRupiah: Number(e.target.value) })
                }
                className="w-full border border-black px-2 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="mb-1 block font-bold">Batas Maks Pilihan Wali (Rp)</label>
              <input
                type="number"
                min={10000}
                disabled={!canEditPolicy}
                value={policy.guardianMaxDailyLimitRupiah}
                onChange={(e) =>
                  setPolicy({ ...policy, guardianMaxDailyLimitRupiah: Number(e.target.value) })
                }
                className="w-full border border-black px-2 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="mb-1 block font-bold">Ambang Maker-Checker Top-Up (Rp)</label>
              <input
                type="number"
                min={10000}
                disabled={!canEditPolicy}
                value={policy.topupMakerCheckerThresholdRupiah}
                onChange={(e) =>
                  setPolicy({
                    ...policy,
                    topupMakerCheckerThresholdRupiah: Number(e.target.value),
                  })
                }
                className="w-full border border-black px-2 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="mb-1 block font-bold">Ambang Transaksi Besar POS (Rp)</label>
              <input
                type="number"
                min={5000}
                disabled={!canEditPolicy}
                value={policy.largeTransactionThresholdRupiah}
                onChange={(e) =>
                  setPolicy({ ...policy, largeTransactionThresholdRupiah: Number(e.target.value) })
                }
                className="w-full border border-black px-2 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="mb-1 block font-bold">Batas Ambil Tunai UMKM (Menit)</label>
              <input
                type="number"
                min={5}
                max={1440}
                disabled={!canEditPolicy}
                value={policy.cashSettlementExpiryMinutes}
                onChange={(e) =>
                  setPolicy({ ...policy, cashSettlementExpiryMinutes: Number(e.target.value) })
                }
                className="w-full border border-black px-2 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="mb-1 block font-bold">Jam Auto-Rekap WA (0–23 WIB)</label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={23}
                  disabled={!canEditPolicy}
                  value={policy.dailyWaRecapHourWib}
                  onChange={(e) =>
                    setPolicy({ ...policy, dailyWaRecapHourWib: Number(e.target.value) })
                  }
                  className="w-20 border border-black px-2 py-1.5 font-mono"
                />
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    disabled={!canEditPolicy}
                    checked={policy.autoDailyWaRecapEnabled}
                    onChange={(e) =>
                      setPolicy({ ...policy, autoDailyWaRecapEnabled: e.target.checked })
                    }
                  />
                  Aktifkan Otomatis
                </label>
              </div>
            </div>
            {canEditPolicy && (
              <div className="md:col-span-3">
                <button
                  type="submit"
                  disabled={busy}
                  className="border border-black bg-black px-4 py-1.5 font-bold text-white disabled:opacity-50"
                >
                  Simpan Kebijakan Pondok
                </button>
              </div>
            )}
          </form>
        </section>
      )}

      {/* 2. Tagihan Rutin Pondok (SPP / Uang Makan / Asrama / Laundry) */}
      {(canManageBills || user.role === 'PIMPINAN') && (
        <section className="border border-black p-4 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black pb-2">
            <div>
              <h2 className="text-sm font-bold uppercase">
                2. Tagihan Rutin Santri (SPP / Uang Makan / Asrama)
              </h2>
              <p>
                Tampil langsung di Portal Orang Tua (/ortu) · Total Dana Terkumpul:{' '}
                <strong className="font-mono">{formatRupiah(collectedBalance)}</strong>
              </p>
            </div>
          </div>

          {canManageBills && (
            <form onSubmit={handleCreateBills} className="grid gap-2 border border-black bg-neutral-100 p-3 md:grid-cols-3">
              <div>
                <label className="mb-1 block font-bold">Kategori</label>
                <select
                  value={billCategory}
                  onChange={(e) => setBillCategory(e.target.value as BillCategory)}
                  className="w-full border border-black bg-white px-2 py-1.5"
                >
                  {BILL_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-bold">Judul Tagihan</label>
                <input
                  type="text"
                  required
                  value={billTitle}
                  onChange={(e) => setBillTitle(e.target.value)}
                  className="w-full border border-black bg-white px-2 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-bold">Periode (mis. 2026-12)</label>
                <input
                  type="text"
                  required
                  value={billPeriod}
                  onChange={(e) => setBillPeriod(e.target.value)}
                  className="w-full border border-black bg-white px-2 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block font-bold">Nominal (Rp)</label>
                <input
                  type="number"
                  min={1000}
                  required
                  value={billAmount}
                  onChange={(e) => setBillAmount(e.target.value)}
                  className="w-full border border-black bg-white px-2 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block font-bold">Jatuh Tempo</label>
                <input
                  type="date"
                  required
                  value={billDueDate}
                  onChange={(e) => setBillDueDate(e.target.value)}
                  className="w-full border border-black bg-white px-2 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block font-bold">Sasaran Kelas</label>
                <select
                  value={billClassId}
                  onChange={(e) => setBillClassId(e.target.value)}
                  className="w-full border border-black bg-white px-2 py-1.5"
                >
                  <option value="">Semua Kelas Aktif</option>
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-3">
                <button
                  type="submit"
                  disabled={busy}
                  className="border border-black bg-black px-4 py-1.5 font-bold text-white disabled:opacity-50"
                >
                  Terbitkan Tagihan Massal
                </button>
              </div>
            </form>
          )}

          <div className="max-h-72 overflow-y-auto">
            <table className="w-full border-collapse border border-black">
              <thead>
                <tr className="border-b border-black bg-neutral-100">
                  <th className="border-r border-black p-2 text-left">No. Tagihan</th>
                  <th className="border-r border-black p-2 text-left">Santri</th>
                  <th className="border-r border-black p-2 text-left">Tagihan</th>
                  <th className="border-r border-black p-2 text-right">Nominal</th>
                  <th className="border-r border-black p-2 text-left">Status</th>
                  <th className="p-2 text-left">Aksi Keuangan</th>
                </tr>
              </thead>
              <tbody>
                {bills.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-3 text-center">
                      Belum ada tagihan rutin pondok yang diterbitkan.
                    </td>
                  </tr>
                )}
                {bills.map((b) => (
                  <tr key={b.id} className="border-b border-black">
                    <td className="border-r border-black p-2 font-mono">{b.billNo}</td>
                    <td className="border-r border-black p-2">
                      <strong>{b.studentName}</strong>
                      <div className="font-mono text-[11px]">
                        {b.className} · Saldo: {formatRupiah(b.walletBalanceRupiah)}
                      </div>
                    </td>
                    <td className="border-r border-black p-2">
                      <span className="font-mono font-bold">[{b.category}]</span> {b.title}
                      <div className="text-[11px]">
                        Periode {b.periodLabel} · Tempo {b.dueDate}
                      </div>
                    </td>
                    <td className="border-r border-black p-2 text-right font-mono font-bold">
                      {formatRupiah(b.amountRupiah)}
                    </td>
                    <td className="border-r border-black p-2 font-mono">
                      <strong>{b.status}</strong>
                      {b.paymentChannel && <div className="text-[11px]">{b.paymentChannel}</div>}
                    </td>
                    <td className="p-2">
                      {b.status === 'BELUM_BAYAR' && canManageBills ? (
                        <div className="flex flex-wrap gap-1">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handlePayBill(b.id, 'TUNAI_LOKET')}
                            className="border border-black bg-black px-2 py-1 text-[11px] font-bold text-white"
                          >
                            Tunai Loket
                          </button>
                          <button
                            type="button"
                            disabled={busy || b.walletBalanceRupiah < b.amountRupiah}
                            onClick={() => void handlePayBill(b.id, 'DOMPET_SANTRI')}
                            className="border border-black bg-white px-2 py-1 text-[11px] font-bold disabled:opacity-40"
                          >
                            Potong Dompet
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleCancelBill(b.id)}
                            className="border border-black bg-white px-2 py-1 text-[11px]"
                          >
                            Batal
                          </button>
                        </div>
                      ) : (
                        <span className="font-mono text-[11px]">
                          {b.paidAt ? formatWib(b.paidAt) : '-'}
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

      {/* 3. Kenaikan Kelas Massal & Kelulusan / Pengembalian Saldo Alumni */}
      {isAdmin && (
        <div className="grid gap-6 md:grid-cols-2 text-xs">
          <section className="border border-black p-4 space-y-3">
            <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
              3A. Kenaikan Kelas Massal (Tutup Tahun Ajaran)
            </h3>
            <form onSubmit={handlePromoteClass} className="space-y-2">
              <div>
                <label className="mb-1 block font-bold">Dari Kelas Asal</label>
                <select
                  required
                  value={fromClassId}
                  onChange={(e) => setFromClassId(e.target.value)}
                  className="w-full border border-black px-2 py-1.5"
                >
                  <option value="">-- Pilih Kelas Asal --</option>
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-bold">Ke Kelas Tujuan</label>
                <select
                  required
                  value={toClassId}
                  onChange={(e) => setToClassId(e.target.value)}
                  className="w-full border border-black px-2 py-1.5"
                >
                  <option value="">-- Pilih Kelas Tujuan --</option>
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <input
                type="text"
                placeholder="Catatan kenaikan kelas (opsional)"
                value={promoteNote}
                onChange={(e) => setPromoteNote(e.target.value)}
                className="w-full border border-black px-2 py-1.5"
              />
              <button
                type="submit"
                disabled={busy || classes.length < 2}
                className="w-full border border-black bg-black px-3 py-1.5 font-bold text-white disabled:opacity-40"
              >
                Pindahkan Semua Santri Aktif
              </button>
            </form>
          </section>

          <section className="border border-black p-4 space-y-3">
            <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
              3B. Kelulusan / Keluar & Pengembalian Sisa Saldo
            </h3>
            <form onSubmit={handleGraduateStudent} className="space-y-2">
              <div>
                <label className="mb-1 block font-bold">Pilih Santri Aktif</label>
                <select
                  required
                  value={gradStudentId}
                  onChange={(e) => setGradStudentId(e.target.value)}
                  className="w-full border border-black px-2 py-1.5"
                >
                  <option value="">-- Pilih Santri --</option>
                  {activeStudents.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.fullName} ({s.className}) — Saldo {formatRupiah(s.walletBalanceRupiah)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block font-bold">Status Baru</label>
                  <select
                    value={gradStatus}
                    onChange={(e) => setGradStatus(e.target.value as 'LULUS' | 'KELUAR' | 'PINDAH')}
                    className="w-full border border-black px-2 py-1.5"
                  >
                    <option value="LULUS">LULUS (Alumni)</option>
                    <option value="KELUAR">KELUAR</option>
                    <option value="PINDAH">PINDAH</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-bold">Kanal Pengembalian Saldo</label>
                  <select
                    value={gradChannel}
                    onChange={(e) =>
                      setGradChannel(e.target.value as 'KAS_PONDOK' | 'REKENING_BANK')
                    }
                    className="w-full border border-black px-2 py-1.5"
                  >
                    <option value="KAS_PONDOK">Cash Tunai Loket</option>
                    <option value="REKENING_BANK">Transfer Bank</option>
                  </select>
                </div>
              </div>
              <input
                type="text"
                required
                placeholder="Alasan / berita acara pengembalian"
                value={gradReason}
                onChange={(e) => setGradReason(e.target.value)}
                className="w-full border border-black px-2 py-1.5"
              />
              <button
                type="submit"
                disabled={busy || activeStudents.length === 0}
                className="w-full border border-black bg-black px-3 py-1.5 font-bold text-white disabled:opacity-40"
              >
                Luluskan & Kembalikan Sisa Saldo
              </button>
            </form>
          </section>
        </div>
      )}

      {/* 4. Background Worker & Backup Snapshot JSON */}
      {workerStatus && (
        <section className="border border-black p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black pb-2">
            <h3 className="text-sm font-bold uppercase">
              4. Pemeliharaan Otomatis (Background Worker) & Backup Snapshot
            </h3>
            {canOperateWorker && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRunWorkerNow(false)}
                  className="border border-black bg-white px-3 py-1.5 font-bold hover:bg-neutral-200"
                >
                  Jalankan Pemeliharaan Sekarang
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadBackup()}
                  className="border border-black bg-black px-3 py-1.5 font-bold text-white"
                >
                  Unduh Backup JSON
                </button>
              </div>
            )}
          </div>
          <div className="grid gap-3 md:grid-cols-4 font-mono">
            <div className="border border-black p-2">
              <div>Worker Interval</div>
              <strong>{workerStatus.workerEnabled ? 'AKTIF (60s)' : 'NONAKTIF'}</strong>
            </div>
            <div className="border border-black p-2">
              <div>WA Provider</div>
              <strong>
                {workerStatus.waProvider.toUpperCase()} (
                {workerStatus.waWebhookConfigured ? 'URL TERPASANG' : 'SIMULASI'})
              </strong>
            </div>
            <div className="border border-black p-2">
              <div>Settlement Disapu Otomatis</div>
              <strong>{workerStatus.workerState.totalSweptSettlements}</strong>
            </div>
            <div className="border border-black p-2">
              <div>Rekap WA Otomatis Terakhir</div>
              <strong>{workerStatus.workerState.lastDailyRecapWibDate ?? 'Belum jalan'}</strong>
            </div>
          </div>
        </section>
      )}
    </div>
  )
}
