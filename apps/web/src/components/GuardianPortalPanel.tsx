import { useEffect, useState } from 'react'
import {
  formatRupiah,
  formatWib,
  SIMULATED_BANKS,
  type SimulatedBank,
} from '@pondok/shared'
import { apiFetch, type PublicUser } from '../api.ts'
import { isSafeStudentImageUrl } from '../photo.ts'

interface GuardianChildRow {
  id: string
  nis: string
  fullName: string
  className: string
  photoUrl: string
  status: string
  vaNumber: string
  balanceRupiah: number
  dailyLimitRupiah: number
  spentTodayRupiah: number
  remainingDailyLimitRupiah: number
  pinStatus: 'BELUM_ADA' | 'AKTIF' | 'TERKUNCI'
  biometrics: Array<{
    id: string
    method: string
    label: string
    isLocked: boolean
  }>
  recentTransactions: Array<{
    id: string
    receiptNo: string
    umkmName: string
    amountRupiah: number
    status: string
    createdAt: string
  }>
  recentTopups: Array<{
    id: string
    type: string
    amountRupiah: number
    uniqueCode: number
    totalTransferRupiah: number
    status: string
    proofNote: string | null
    receiptNo: string | null
    createdAt: string
    verifiedAt: string | null
  }>
  collectiveFunds: Array<{
    id: string
    name: string
    description: string
    targetAmountPerStudentRupiah: number
    paidTotalRupiah: number
    paid: boolean
  }>
  bills: Array<{
    id: string
    billNo: string
    category: string
    title: string
    periodLabel: string
    amountRupiah: number
    dueDate: string
    status: 'BELUM_BAYAR' | 'LUNAS' | 'DIBATALKAN'
    paymentChannel: string | null
    paidAt: string | null
  }>
}

interface GuardianPortalResponse {
  guardian: {
    id: string
    fullName: string
    whatsappNumber: string
  } | null
  guardiansList: Array<{
    id: string
    fullName: string
    whatsappNumber: string
  }>
  children: GuardianChildRow[]
  simulatorEnabled: boolean
  policyCapRupiah: number
}

export function GuardianPortalPanel({ user }: { user: PublicUser }) {
  const [data, setData] = useState<GuardianPortalResponse | null>(null)
  const [previewGuardianId, setPreviewGuardianId] = useState('')
  const [selectedChildId, setSelectedChildId] = useState('')

  const [topupAmount, setTopupAmount] = useState('100000')
  const [bankCode, setBankCode] = useState<SimulatedBank>('BSI')
  const [topupNote, setTopupNote] = useState('')
  const [limitInput, setLimitInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  async function load(guardianIdOverride?: string) {
    try {
      const targetGid = guardianIdOverride ?? previewGuardianId
      const query = targetGid ? `?guardianId=${encodeURIComponent(targetGid)}` : ''
      const res = await apiFetch<GuardianPortalResponse>(`/api/guardian/portal${query}`)
      setData(res)
      if (res.guardian && !targetGid) {
        setPreviewGuardianId(res.guardian.id)
      }
      const firstChild = res.children[0]
      const currentExists = res.children.some((c) => c.id === selectedChildId)
      const activeChild = currentExists
        ? res.children.find((c) => c.id === selectedChildId)
        : firstChild
      if (activeChild) {
        setSelectedChildId(activeChild.id)
        setLimitInput(String(activeChild.dailyLimitRupiah))
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat Portal Orang Tua')
    }
  }

  useEffect(() => {
    void load()
  }, [user.id])

  const activeChild =
    data?.children.find((c) => c.id === selectedChildId) ?? data?.children[0] ?? null

  async function handleCreateTransferTopup(e: React.FormEvent) {
    e.preventDefault()
    if (!activeChild) return
    setMsg(null)
    setErr(null)
    setBusy(true)
    try {
      const res = await apiFetch<{
        topup: { id: string; totalTransferRupiah: number; uniqueCode: number }
        vaNumber: string
        bankCode: string
      }>('/api/guardian/topup-transfer', {
        method: 'POST',
        body: JSON.stringify({
          studentId: activeChild.id,
          amountRupiah: Number(topupAmount),
          bankCode,
          note: topupNote.trim() || undefined,
          idempotencyKey: `ortu_${activeChild.id}_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        }),
      })
      setTopupNote('')
      setMsg(
        `Instruksi transfer VA ${res.bankCode} dibuat: No. VA ${res.vaNumber} · Total Transfer ${formatRupiah(res.topup.totalTransferRupiah)} (termasuk kode unik ${res.topup.uniqueCode}).`,
      )
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal membuat instruksi transfer')
    } finally {
      setBusy(false)
    }
  }

  async function handleSimulateTransferPaid(topupId: string) {
    setMsg(null)
    setErr(null)
    setBusy(true)
    try {
      const res = await apiFetch<{ balanceAfterRupiah: number }>(
        `/api/guardian/topup-transfer/${topupId}/simulate-paid`,
        { method: 'POST', body: JSON.stringify({}) },
      )
      setMsg(
        `Simulasi pembayaran VA berhasil! Saldo dompet anak sekarang ${formatRupiah(res.balanceAfterRupiah)}.`,
      )
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Simulasi transfer gagal')
    } finally {
      setBusy(false)
    }
  }

  async function handleUpdateDailyLimit(e: React.FormEvent) {
    e.preventDefault()
    if (!activeChild) return
    setMsg(null)
    setErr(null)
    setBusy(true)
    try {
      const res = await apiFetch<{ dailyLimitRupiah: number }>(
        `/api/guardian/students/${activeChild.id}/daily-limit`,
        {
          method: 'PATCH',
          body: JSON.stringify({ dailyLimitRupiah: Number(limitInput) }),
        },
      )
      setMsg(
        `Batas jajan harian ${activeChild.fullName} diperbarui menjadi ${formatRupiah(res.dailyLimitRupiah)}/hari.`,
      )
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memperbarui batas jajan harian')
    } finally {
      setBusy(false)
    }
  }

  async function handleToggleBiometricLock(locked: boolean) {
    if (!activeChild) return
    setMsg(null)
    setErr(null)
    setBusy(true)
    try {
      await apiFetch(`/api/guardian/students/${activeChild.id}/toggle-biometric-lock`, {
        method: 'POST',
        body: JSON.stringify({ locked }),
      })
      setMsg(
        locked
          ? `Kartu/biometrik ${activeChild.fullName} berhasil DIBEKUKAN sementara.`
          : `Kartu/biometrik ${activeChild.fullName} DIAKTIFKAN kembali.`,
      )
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengubah status kunci kartu/biometrik')
    } finally {
      setBusy(false)
    }
  }

  async function handlePayChildBill(billId: string) {
    setMsg(null)
    setErr(null)
    setBusy(true)
    try {
      const res = await apiFetch<{ bill: { billNo: string; title: string; amountRupiah: number } }>(
        `/api/guardian/bills/${billId}/pay`,
        {
          method: 'POST',
          body: JSON.stringify({}),
        },
      )
      setMsg(
        `Tagihan ${res.bill.billNo} (${res.bill.title}) sebesar ${formatRupiah(res.bill.amountRupiah)} LUNAS dari saldo dompet anak.`,
      )
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal membayar tagihan anak')
    } finally {
      setBusy(false)
    }
  }

  if (!data) {
    return (
      <div className="border border-black p-4 font-mono text-xs">
        Memuat Portal Orang Tua / Wali Santri...
      </div>
    )
  }

  const anyBioLocked = activeChild?.biometrics.some((b) => b.isLocked) ?? false

  return (
    <div className="space-y-6">
      {msg && <div className="border border-black bg-neutral-100 p-3 text-sm">{msg}</div>}
      {err && <div className="border border-black bg-neutral-100 p-3 text-sm font-bold">{err}</div>}

      {/* Header Info Wali & Preview Selector untuk Admin/Pimpinan */}
      <section className="border-2 border-black bg-neutral-100 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-xs font-mono uppercase">PORTAL WALI SANTRI (ORANG TUA)</div>
          <h2 className="text-base font-bold uppercase">
            {data.guardian ? `${data.guardian.fullName} (${data.guardian.whatsappNumber})` : 'Belum ada data wali santri tertaut'}
          </h2>
          <p className="text-xs">
            Pantau saldo & jajan anak secara real-time, isi saldo lewat Transfer Virtual Account,
            dan atur batas jajan harian.
          </p>
        </div>

        {data.guardiansList.length > 0 && (
          <div className="text-xs">
            <label className="block font-bold uppercase">Pratinjau Wali (Admin/Pimpinan)</label>
            <select
              value={previewGuardianId}
              onChange={(e) => {
                setPreviewGuardianId(e.target.value)
                void load(e.target.value)
              }}
              className="mt-1 border border-black bg-white px-2 py-1.5"
            >
              {data.guardiansList.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.fullName} ({g.whatsappNumber})
                </option>
              ))}
            </select>
          </div>
        )}
      </section>

      {data.children.length === 0 ? (
        <div className="border border-black p-4 text-xs">
          Belum ada data santri yang tertaut dengan akun wali ini. Hubungi Admin Keuangan pondok.
        </div>
      ) : (
        <>
          {/* Pilih Anak jika lebih dari 1 */}
          <section className="grid gap-3 md:grid-cols-3">
            {data.children.map((child) => (
              <button
                key={child.id}
                type="button"
                onClick={() => {
                  setSelectedChildId(child.id)
                  setLimitInput(String(child.dailyLimitRupiah))
                }}
                className={`text-left border p-3 text-xs flex items-center gap-3 ${
                  activeChild?.id === child.id
                    ? 'border-2 border-black bg-neutral-100'
                    : 'border-black bg-white hover:bg-neutral-100'
                }`}
              >
                {isSafeStudentImageUrl(child.photoUrl) ? (
                  <img
                    src={child.photoUrl}
                    alt={child.fullName}
                    className="h-12 w-12 border border-black object-cover shrink-0"
                  />
                ) : (
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center border border-black bg-white font-mono text-[10px] font-bold">
                    FOTO
                  </div>
                )}
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="font-bold uppercase truncate">{child.fullName}</div>
                  <div className="font-mono text-[11px]">
                    {child.className} · NIS {child.nis}
                  </div>
                  <div className="font-mono font-bold text-sm">
                    {formatRupiah(child.balanceRupiah)}
                  </div>
                </div>
              </button>
            ))}
          </section>

          {activeChild && (
            <>
              {/* Ringkasan Saldo, VA & Kontrol Orang Tua */}
              <div className="grid gap-6 md:grid-cols-2">
                {/* Top-Up Transfer VA */}
                <section className="border border-black p-4 space-y-3 text-xs">
                  <div className="border-b border-black pb-2">
                    <h3 className="text-sm font-bold uppercase">
                      Isi Saldo Anak via Transfer Virtual Account
                    </h3>
                    <div className="mt-1 font-mono">
                      Nomor VA Tetap {activeChild.fullName}:{' '}
                      <strong className="border border-black bg-neutral-100 px-2 py-0.5 text-sm">
                        {activeChild.vaNumber}
                      </strong>
                    </div>
                  </div>

                  <form onSubmit={handleCreateTransferTopup} className="space-y-3">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div>
                        <label className="block font-bold uppercase">Nominal Top-Up (Rp)</label>
                        <input
                          type="number"
                          min={10000}
                          step={5000}
                          required
                          value={topupAmount}
                          onChange={(e) => setTopupAmount(e.target.value)}
                          className="mt-1 w-full border border-black px-2 py-1.5 font-mono text-sm font-bold"
                        />
                      </div>
                      <div>
                        <label className="block font-bold uppercase">Bank Tujuan VA</label>
                        <select
                          value={bankCode}
                          onChange={(e) => setBankCode(e.target.value as SimulatedBank)}
                          className="mt-1 w-full border border-black bg-white px-2 py-1.5"
                        >
                          {SIMULATED_BANKS.map((b) => (
                            <option key={b} value={b}>
                              Bank {b} Virtual Account
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {[50000, 100000, 200000, 500000].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setTopupAmount(String(preset))}
                          className="border border-black px-2 py-0.5 font-mono hover:bg-neutral-200"
                        >
                          {formatRupiah(preset)}
                        </button>
                      ))}
                    </div>

                    <input
                      type="text"
                      placeholder="Catatan transfer (opsional, misal: Uang saku bulan ini)"
                      value={topupNote}
                      onChange={(e) => setTopupNote(e.target.value)}
                      className="w-full border border-black px-2 py-1.5"
                    />

                    <button
                      type="submit"
                      disabled={busy}
                      className="w-full border border-black bg-black px-3 py-2 font-bold text-white disabled:opacity-50"
                    >
                      Buat Kode Transfer VA
                    </button>
                  </form>
                </section>

                {/* Kontrol Batas Jajan & Keamanan Kartu/Biometrik */}
                <section className="border border-black p-4 space-y-4 text-xs">
                  <div className="border-b border-black pb-2">
                    <h3 className="text-sm font-bold uppercase">
                      Kontrol Harian & Keamanan Santri
                    </h3>
                    <div className="mt-1 grid grid-cols-3 gap-2 font-mono">
                      <div className="border border-black p-2">
                        <div className="text-[10px]">SALDO DOMPET</div>
                        <strong>{formatRupiah(activeChild.balanceRupiah)}</strong>
                      </div>
                      <div className="border border-black p-2">
                        <div className="text-[10px]">JAJAN HARI INI</div>
                        <strong>{formatRupiah(activeChild.spentTodayRupiah)}</strong>
                      </div>
                      <div className="border border-black p-2">
                        <div className="text-[10px]">SISA JATAH HARI INI</div>
                        <strong>{formatRupiah(activeChild.remainingDailyLimitRupiah)}</strong>
                      </div>
                    </div>
                  </div>

                  <form onSubmit={handleUpdateDailyLimit} className="space-y-2">
                    <label className="block font-bold uppercase">
                      Atur Batas Jajan Harian (Rp 5.000 – {formatRupiah(data.policyCapRupiah)})
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="number"
                        min={5000}
                        max={data.policyCapRupiah}
                        step={1000}
                        required
                        value={limitInput}
                        onChange={(e) => setLimitInput(e.target.value)}
                        className="flex-1 border border-black px-2 py-1.5 font-mono font-bold"
                      />
                      <button
                        type="submit"
                        disabled={busy}
                        className="border border-black bg-black px-3 py-1.5 font-bold text-white disabled:opacity-50"
                      >
                        Simpan Batas
                      </button>
                    </div>
                  </form>

                  <div className="border-t border-black pt-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <strong>Status PIN:</strong>{' '}
                        <span className="font-mono">{activeChild.pinStatus}</span> ·{' '}
                        <strong>Biometrik/Kartu:</strong>{' '}
                        <span className="font-mono">{activeChild.biometrics.length} terdaftar</span>
                      </div>
                      {activeChild.biometrics.length > 0 && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleToggleBiometricLock(!anyBioLocked)}
                          className="border border-black bg-white px-3 py-1 font-bold hover:bg-neutral-200 disabled:opacity-50"
                        >
                          {anyBioLocked
                            ? 'Buka Blokir Kartu / Biometrik'
                            : 'Bekukan Kartu / Biometrik Sementara'}
                        </button>
                      )}
                    </div>
                    {activeChild.biometrics.length > 0 && (
                      <div className="font-mono text-[11px]">
                        {activeChild.biometrics
                          .map((b) => `${b.label} [${b.isLocked ? 'TERKUNCI' : 'AKTIF'}]`)
                          .join(' · ')}
                      </div>
                    )}
                  </div>
                </section>
              </div>

              {/* Riwayat Transfer Top-Up VA */}
              <section className="border border-black p-4 space-y-3 text-xs">
                <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
                  Riwayat Top-Up Saldo Anak ({activeChild.recentTopups.length})
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse border border-black">
                    <thead>
                      <tr className="border-b border-black bg-neutral-100">
                        <th className="border-r border-black p-2 text-left">Waktu (WIB)</th>
                        <th className="border-r border-black p-2 text-left">Jalur</th>
                        <th className="border-r border-black p-2 text-right">Nominal</th>
                        <th className="border-r border-black p-2 text-right">Total Transfer</th>
                        <th className="border-r border-black p-2 text-left">Status</th>
                        <th className="p-2 text-left">Aksi</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeChild.recentTopups.length === 0 && (
                        <tr>
                          <td colSpan={6} className="p-3 text-center">
                            Belum ada riwayat top-up untuk ananda {activeChild.fullName}.
                          </td>
                        </tr>
                      )}
                      {activeChild.recentTopups.map((t) => (
                        <tr key={t.id} className="border-b border-black">
                          <td className="border-r border-black p-2 font-mono">{formatWib(t.createdAt)}</td>
                          <td className="border-r border-black p-2">
                            <span className="font-mono font-bold">{t.type}</span>
                            {t.proofNote && <div className="text-[11px]">{t.proofNote}</div>}
                          </td>
                          <td className="border-r border-black p-2 text-right font-mono">
                            {formatRupiah(t.amountRupiah)}
                          </td>
                          <td className="border-r border-black p-2 text-right font-mono font-bold">
                            {formatRupiah(t.totalTransferRupiah)}
                          </td>
                          <td className="border-r border-black p-2 font-mono font-bold">{t.status}</td>
                          <td className="p-2">
                            {t.status === 'MENUNGGU' && data.simulatorEnabled && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleSimulateTransferPaid(t.id)}
                                className="border border-black bg-black px-2 py-1 text-[11px] font-bold text-white"
                              >
                                Simulasikan Transfer VA Masuk
                              </button>
                            )}
                            {t.status === 'TERVERIFIKASI' && t.receiptNo && (
                              <span className="font-mono text-[11px]">{t.receiptNo}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Riwayat Belanja UMKM & Status Iuran Kegiatan */}
              <div className="grid gap-6 md:grid-cols-2 text-xs">
                <section className="border border-black p-4 space-y-2">
                  <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
                    Riwayat Jajan Anak di Kantin / UMKM ({activeChild.recentTransactions.length})
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse border border-black">
                      <thead>
                        <tr className="border-b border-black bg-neutral-100">
                          <th className="border-r border-black p-2 text-left">Waktu</th>
                          <th className="border-r border-black p-2 text-left">Unit UMKM</th>
                          <th className="border-r border-black p-2 text-right">Nominal</th>
                          <th className="p-2 text-left">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeChild.recentTransactions.length === 0 && (
                          <tr>
                            <td colSpan={4} className="p-3 text-center">
                              Belum ada riwayat belanja di kantin/UMKM.
                            </td>
                          </tr>
                        )}
                        {activeChild.recentTransactions.map((tx) => (
                          <tr key={tx.id} className="border-b border-black">
                            <td className="border-r border-black p-2 font-mono">
                              {formatWib(tx.createdAt)}
                            </td>
                            <td className="border-r border-black p-2">{tx.umkmName}</td>
                            <td className="border-r border-black p-2 text-right font-mono font-bold">
                              {formatRupiah(tx.amountRupiah)}
                            </td>
                            <td className="p-2 font-mono">{tx.status}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section className="border border-black p-4 space-y-2">
                  <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
                    Status Iuran Kegiatan Santri ({activeChild.collectiveFunds.length})
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse border border-black">
                      <thead>
                        <tr className="border-b border-black bg-neutral-100">
                          <th className="border-r border-black p-2 text-left">Kegiatan</th>
                          <th className="border-r border-black p-2 text-right">Target</th>
                          <th className="p-2 text-left">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeChild.collectiveFunds.length === 0 && (
                          <tr>
                            <td colSpan={3} className="p-3 text-center">
                              Belum ada dompet iuran kegiatan aktif untuk kelas anak ini.
                            </td>
                          </tr>
                        )}
                        {activeChild.collectiveFunds.map((f) => (
                          <tr key={f.id} className="border-b border-black">
                            <td className="border-r border-black p-2">
                              <strong>{f.name}</strong>
                              <div className="text-[11px]">{f.description}</div>
                            </td>
                            <td className="border-r border-black p-2 text-right font-mono">
                              {f.targetAmountPerStudentRupiah > 0
                                ? formatRupiah(f.targetAmountPerStudentRupiah)
                                : 'Fleksibel'}
                            </td>
                            <td className="p-2 font-mono font-bold">
                              {f.paid ? `LUNAS (${formatRupiah(f.paidTotalRupiah)})` : 'BELUM BAYAR'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>

              {/* Tagihan Rutin Pondok (SPP / Uang Makan / Asrama) */}
              <section className="border border-black p-4 space-y-3 text-xs">
                <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
                  Tagihan Pondok — SPP / Uang Makan / Asrama ({(activeChild.bills ?? []).length})
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse border border-black">
                    <thead>
                      <tr className="border-b border-black bg-neutral-100">
                        <th className="border-r border-black p-2 text-left">No. & Tagihan</th>
                        <th className="border-r border-black p-2 text-left">Periode & Tempo</th>
                        <th className="border-r border-black p-2 text-right">Nominal</th>
                        <th className="border-r border-black p-2 text-left">Status</th>
                        <th className="p-2 text-left">Aksi</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(activeChild.bills ?? []).length === 0 && (
                        <tr>
                          <td colSpan={5} className="p-3 text-center">
                            Belum ada tagihan SPP/makan/asrama untuk ananda {activeChild.fullName}.
                          </td>
                        </tr>
                      )}
                      {(activeChild.bills ?? []).map((b) => (
                        <tr key={b.id} className="border-b border-black">
                          <td className="border-r border-black p-2">
                            <span className="font-mono font-bold">{b.billNo}</span> ·{' '}
                            <strong>{b.title}</strong>
                          </td>
                          <td className="border-r border-black p-2 font-mono">
                            {b.periodLabel} · Tempo {b.dueDate}
                          </td>
                          <td className="border-r border-black p-2 text-right font-mono font-bold">
                            {formatRupiah(b.amountRupiah)}
                          </td>
                          <td className="border-r border-black p-2 font-mono font-bold">{b.status}</td>
                          <td className="p-2">
                            {b.status === 'BELUM_BAYAR' ? (
                              <button
                                type="button"
                                disabled={busy || activeChild.balanceRupiah < b.amountRupiah}
                                onClick={() => void handlePayChildBill(b.id)}
                                className="border border-black bg-black px-2.5 py-1 text-[11px] font-bold text-white disabled:opacity-40"
                              >
                                {activeChild.balanceRupiah >= b.amountRupiah
                                  ? 'Bayar dari Saldo Dompet'
                                  : 'Saldo Dompet Belum Cukup'}
                              </button>
                            ) : (
                              <span className="font-mono text-[11px]">
                                {b.paidAt ? formatWib(b.paidAt) : 'LUNAS'}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </>
      )}
    </div>
  )
}
