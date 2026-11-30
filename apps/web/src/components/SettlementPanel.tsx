import { useEffect, useState } from 'react'
import {
  formatRupiah,
  formatWib,
  type SettlementChannel,
  type SettlementPickupSchedule,
  type SettlementStatus,
} from '@pondok/shared'
import { apiFetch, type PublicUser } from '../api.ts'
import { printThermalViaIframe } from '../receiptPrint.ts'

interface UmkmBalanceRow {
  id: string
  name: string
  category: string
  settlementRule: string
  balanceRupiah: number
}

interface SettlementRow {
  id: string
  settlementNo: string
  umkmId: string
  umkmName: string
  amountRupiah: number
  channel: SettlementChannel
  pickupSchedule: SettlementPickupSchedule
  digitalVoucherCode: string | null
  pickupExpiresAt: string | null
  note: string | null
  status: SettlementStatus
  requestedByUserId: string
  requestedByName: string
  approvedByName: string | null
  cashHandedOverByName: string | null
  cashHandedOverAt: string | null
  rejectionReason: string | null
  journalId: string | null
  createdAt: string
  decidedAt: string | null
}

function formatCountdown(expiresAtIso: string | null, nowMs: number): string {
  if (!expiresAtIso) return '-'
  const diffSec = Math.floor((new Date(expiresAtIso).getTime() - nowMs) / 1000)
  if (diffSec <= 0) return '00:00 (HABIS)'
  const mins = Math.floor(diffSec / 60)
  const secs = diffSec % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

function getStatusBadgeLabel(s: SettlementRow): string {
  if (s.status === 'MENUNGGU') return 'MENUNGGU PERSETUJUAN'
  if (s.status === 'SIAP_DIAMBIL') return 'SIAP DIAMBIL (MAKS 30 MENIT)'
  if (s.status === 'KADALUWARSA') return 'KADALUWARSA (LEWAT 30 MENIT)'
  if (s.status === 'DITOLAK') return 'DITOLAK'
  if (s.channel === 'REKENING_BANK') return 'CAIR / TRANSFER SELESAI'
  return 'SUDAH DITERIMA / CAIR'
}

export function SettlementPanel({ user }: { user: PublicUser }) {
  const [umkmBalances, setUmkmBalances] = useState<UmkmBalanceRow[]>([])
  const [settlements, setSettlements] = useState<SettlementRow[]>([])
  const [selectedUmkmId, setSelectedUmkmId] = useState('')
  const [amountRupiah, setAmountRupiah] = useState('')
  const [channel, setChannel] = useState<SettlementChannel>('KAS_PONDOK')
  const [note, setNote] = useState('')
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({})
  const [handoverCodes, setHandoverCodes] = useState<Record<string, string>>({})
  const [activeVoucher, setActiveVoucher] = useState<SettlementRow | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const canRequest =
    user.role === 'UMKM' || user.role === 'STAF_KEUANGAN' || user.role === 'ADMIN_KEUANGAN'
  const canApprove =
    user.role === 'ADMIN_KEUANGAN' || user.role === 'STAF_KEUANGAN' || user.role === 'PIMPINAN'
  const canHandoverCash = user.role === 'ADMIN_KEUANGAN' || user.role === 'STAF_KEUANGAN'

  async function load() {
    try {
      const res = await apiFetch<{
        umkmBalances: UmkmBalanceRow[]
        settlements: SettlementRow[]
      }>('/api/settlements')
      setUmkmBalances(res.umkmBalances)
      setSettlements(res.settlements)
      if (!selectedUmkmId && res.umkmBalances[0]) {
        setSelectedUmkmId(res.umkmBalances[0].id)
      }
      if (activeVoucher) {
        const updatedActive = res.settlements.find((item) => item.id === activeVoucher.id) ?? null
        setActiveVoucher(updatedActive)
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat data settlement UMKM')
    }
  }

  useEffect(() => {
    void load()
  }, [user.id])

  const hasReadyCashPickup = settlements.some((s) => s.status === 'SIAP_DIAMBIL')

  useEffect(() => {
    if (!hasReadyCashPickup) return
    const timer = window.setInterval(() => {
      const current = Date.now()
      setNowMs(current)
      const justExpired = settlements.some(
        (s) =>
          s.status === 'SIAP_DIAMBIL' &&
          s.pickupExpiresAt &&
          current > new Date(s.pickupExpiresAt).getTime(),
      )
      if (justExpired) {
        void load()
      }
    }, 1000)
    return () => window.clearInterval(timer)
  }, [hasReadyCashPickup, settlements])

  async function handleRequestSettlement(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    setErr(null)
    try {
      const pickupSchedule: SettlementPickupSchedule =
        channel === 'REKENING_BANK' ? 'TRANSFER_LANGSUNG' : 'AMBIL_SEKARANG_30_MENIT'
      const res = await apiFetch<{ settlement: SettlementRow }>('/api/settlements', {
        method: 'POST',
        body: JSON.stringify({
          umkmId: selectedUmkmId,
          amountRupiah: Number(amountRupiah),
          channel,
          pickupSchedule,
          note: note.trim() || undefined,
        }),
      })
      setMsg(
        channel === 'KAS_PONDOK'
          ? `Pengajuan pencairan tunai ${res.settlement.settlementNo} dibuat. Setelah disetujui, segera ambil di loket dalam 30 menit.`
          : `Pengajuan transfer ${res.settlement.settlementNo} dibuat. Menunggu persetujuan orang kedua.`,
      )
      setAmountRupiah('')
      setNote('')
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengajukan pencairan')
    }
  }

  async function handleApprove(s: SettlementRow) {
    setMsg(null)
    setErr(null)
    try {
      const res = await apiFetch<{ settlement: SettlementRow }>(
        `/api/settlements/${s.id}/approve`,
        {
          method: 'POST',
          body: JSON.stringify({}),
        },
      )
      setMsg(
        s.channel === 'KAS_PONDOK'
          ? `Pengajuan ${s.settlementNo} SIAP DIAMBIL di loket (Voucher: ${res.settlement.digitalVoucherCode ?? '-'}). Batas ambil: 30 menit.`
          : `Transfer ${s.settlementNo} (${formatRupiah(s.amountRupiah)}) disetujui & selesai (Voucher: ${res.settlement.digitalVoucherCode ?? '-'}).`,
      )
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menyetujui pencairan')
      await load()
    }
  }

  async function handleHandoverCash(s: SettlementRow) {
    setMsg(null)
    setErr(null)
    try {
      const pickupCode = (handoverCodes[s.id] ?? '').trim() || undefined
      await apiFetch(`/api/settlements/${s.id}/handover`, {
        method: 'POST',
        body: JSON.stringify({ pickupCode }),
      })
      setMsg(
        `Uang tunai ${s.settlementNo} (${formatRupiah(s.amountRupiah)}) telah diserahkan ke UMKM dan dibukukan ke ledger.`,
      )
      setHandoverCodes((prev) => ({ ...prev, [s.id]: '' }))
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengonfirmasi serah terima tunai')
      await load()
    }
  }

  async function handleReject(s: SettlementRow) {
    setMsg(null)
    setErr(null)
    const reason = (rejectReasons[s.id] ?? '').trim() || 'Ditolak saat verifikasi pencairan'
    try {
      await apiFetch(`/api/settlements/${s.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      })
      setMsg(`Pengajuan pencairan ${s.settlementNo} ditolak.`)
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menolak pencairan')
    }
  }

  function printSettlementSlip(s: SettlementRow) {
    printThermalViaIframe(
      {
        kind: 'SETTLEMENT_UMKM',
        receiptNo: s.settlementNo,
        umkmName: s.umkmName,
        timestampIso: s.decidedAt ?? s.createdAt,
        title: 'PONDOK TRX — BUKTI PENCAIRAN UMKM',
        subtitle: s.umkmName,
        lines: [
          { label: 'No. Pencairan', value: s.settlementNo, bold: true },
          { label: 'Kode Digital', value: s.digitalVoucherCode ?? '-', bold: true },
          { label: 'Tanggal', value: formatWib(s.decidedAt ?? s.createdAt) },
          { label: 'Jalur Dana', value: s.channel === 'REKENING_BANK' ? 'TRANSFER BANK' : 'CASH LOKET' },
          { label: 'Pengaju', value: s.requestedByName },
          { label: 'Penyetuju', value: s.approvedByName ?? '-' },
          { label: 'Serah Tunai', value: s.cashHandedOverAt ? formatWib(s.cashHandedOverAt) : '-' },
        ],
        totalLabel: 'TOTAL PENCAIRAN',
        totalAmountRupiah: s.amountRupiah,
        statusBadge: getStatusBadgeLabel(s),
        footnote: s.note ?? undefined,
      },
      '80mm',
    )
  }

  return (
    <div className="space-y-6">
      {msg && <div className="border border-black bg-neutral-100 p-3 text-sm">{msg}</div>}
      {err && <div className="border border-black bg-neutral-100 p-3 text-sm font-bold">{err}</div>}

      {/* Solusi Real-Time Tanpa Tutup Shift + Batas 30 Menit Cash */}
      <section className="border border-black bg-neutral-100 p-3 text-xs space-y-1">
        <div className="font-bold uppercase">
          Pencairan Real-Time (Tanpa Perlu Tutup Shift)
        </div>
        <ul className="list-disc pl-4 space-y-0.5">
          <li>
            <strong>Tidak perlu klik Tutup Shift</strong> untuk menarik uang! Jika loket tutup jam
            17:00 sedangkan warung buka sampai jam 21:00, UMKM bisa langsung tarik saldo omzet
            yang sudah masuk saat itu juga (Tutup Shift tetap diklik malam hari saat toko tutup).
          </li>
          <li>
            <strong>Cash / Tunai di Loket (Batas Ambil 30 Menit)</strong>: Begitu disetujui
            Keuangan, tunjukkan <strong>Surat Bukti Digital</strong> di HP ke loket dalam{' '}
            <strong>maksimal 30 menit</strong>. Jika lewat 30 menit, penarikan{' '}
            <strong>otomatis gagal (KADALUWARSA)</strong> dan saldo kembali utuh untuk ajukan ulang.
          </li>
          <li>
            <strong>Transfer Rekening Bank</strong>: Bebas antre loket dan tanpa batas waktu 30 menit.
          </li>
        </ul>
      </section>

      {/* Saldo Hak Tagih UMKM */}
      <section className="border border-black p-4 space-y-3">
        <h2 className="border-b border-black pb-2 text-sm font-bold uppercase">
          Saldo Hak Tagih UMKM (Real-Time Siap Dicairkan)
        </h2>
        <div className="grid gap-3 md:grid-cols-3">
          {umkmBalances.length === 0 && (
            <p className="text-xs">Belum ada unit UMKM terdaftar.</p>
          )}
          {umkmBalances.map((u) => (
            <div key={u.id} className="border border-black p-3 text-xs space-y-1">
              <div className="font-bold uppercase">
                {u.name} ({u.category})
              </div>
              <div className="font-mono text-[11px]">Aturan: {u.settlementRule}</div>
              <div className="border-t border-black pt-1 flex justify-between">
                <span>Saldo Hak UMKM Saat Ini:</span>
                <strong className="font-mono">{formatRupiah(u.balanceRupiah)}</strong>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Form Pengajuan Pencairan (Maker) */}
      {canRequest && umkmBalances.length > 0 && (
        <section className="border border-black p-4 space-y-3">
          <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
            Tarik / Cairkan Hak UMKM Sekarang (Tanpa Tutup Shift)
          </h3>
          <form onSubmit={handleRequestSettlement} className="grid gap-3 md:grid-cols-4 text-xs">
            <div>
              <label className="block font-bold uppercase">Unit UMKM</label>
              <select
                value={selectedUmkmId}
                onChange={(e) => setSelectedUmkmId(e.target.value)}
                className="mt-1 w-full border border-black bg-white px-2 py-1.5"
              >
                {umkmBalances.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({formatRupiah(u.balanceRupiah)})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-bold uppercase">Nominal Penarikan (Rp)</label>
              <input
                type="number"
                min={1000}
                step={500}
                required
                value={amountRupiah}
                onChange={(e) => setAmountRupiah(e.target.value)}
                placeholder="Misal: 100000"
                className="mt-1 w-full border border-black px-2 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="block font-bold uppercase">Metode Pencairan</label>
              <select
                value={channel}
                onChange={(e) => setChannel(e.target.value as SettlementChannel)}
                className="mt-1 w-full border border-black bg-white px-2 py-1.5"
              >
                <option value="KAS_PONDOK">Cash di Loket (Batas Ambil 30 Menit)</option>
                <option value="REKENING_BANK">Transfer Rekening Bank (Tanpa Batas Waktu)</option>
              </select>
            </div>
            <div>
              <label className="block font-bold uppercase">Catatan (Opsional)</label>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Misal: Ambil sore sebelum loket tutup"
                className="mt-1 w-full border border-black px-2 py-1.5"
              />
            </div>
            <div className="md:col-span-4">
              <button
                type="submit"
                className="border border-black bg-black px-4 py-2 font-bold text-white"
              >
                Ajukan Penarikan Sekarang
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Modal Surat Bukti Digital (tampil di HP untuk ditunjukkan di loket sebelum 30 menit) */}
      {activeVoucher && (
        <section className="border-2 border-black bg-white p-4 space-y-3">
          <div className="flex items-center justify-between border-b-2 border-black pb-2">
            <div>
              <div className="text-sm font-bold uppercase">
                Surat Bukti Pencairan Digital (Tunjukkan di HP ke Loket)
              </div>
              <div className="font-mono text-xs">
                {activeVoucher.status === 'SIAP_DIAMBIL'
                  ? 'Segera tunjukkan kode ini ke petugas loket sebelum waktu habis (30 menit).'
                  : 'Bukti pencairan digital resmi Pondok TRX (tanpa perlu kertas).'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActiveVoucher(null)}
              className="border border-black px-3 py-1 text-xs font-bold hover:bg-neutral-200"
            >
              Tutup
            </button>
          </div>

          <div className="grid gap-4 md:grid-cols-2 text-xs">
            <div className="border border-black bg-neutral-100 p-3 text-center space-y-1">
              <div className="font-bold uppercase">KODE BUKTI DIGITAL</div>
              <div className="font-mono text-2xl font-bold tracking-widest">
                {activeVoucher.digitalVoucherCode ?? '-'}
              </div>
              <div className="border-t border-black pt-1 font-mono font-bold">
                {getStatusBadgeLabel(activeVoucher)}
              </div>
              {activeVoucher.status === 'SIAP_DIAMBIL' && activeVoucher.pickupExpiresAt && (
                <div className="border border-black bg-white px-2 py-1 font-mono text-sm font-bold">
                  SISA WAKTU AMBIL: {formatCountdown(activeVoucher.pickupExpiresAt, nowMs)}
                </div>
              )}
            </div>

            <div className="border border-black p-3 space-y-1">
              <div className="flex justify-between">
                <span>No. Pengajuan:</span>
                <strong className="font-mono">{activeVoucher.settlementNo}</strong>
              </div>
              <div className="flex justify-between">
                <span>Unit UMKM:</span>
                <strong>{activeVoucher.umkmName}</strong>
              </div>
              <div className="flex justify-between">
                <span>Nominal Cair:</span>
                <strong className="font-mono text-sm">
                  {formatRupiah(activeVoucher.amountRupiah)}
                </strong>
              </div>
              <div className="flex justify-between">
                <span>Metode:</span>
                <strong>
                  {activeVoucher.channel === 'REKENING_BANK'
                    ? 'Transfer Rekening Bank'
                    : 'Cash Tunai di Loket (Maks 30 Menit)'}
                </strong>
              </div>
              <div className="flex justify-between">
                <span>Disetujui Oleh:</span>
                <span>{activeVoucher.approvedByName ?? '-'}</span>
              </div>
              {activeVoucher.cashHandedOverAt && (
                <div className="flex justify-between border-t border-black pt-1">
                  <span>Diserahkan / Cair Pada:</span>
                  <span className="font-mono">{formatWib(activeVoucher.cashHandedOverAt)}</span>
                </div>
              )}
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => printSettlementSlip(activeVoucher)}
              className="border border-black bg-white px-3 py-1.5 text-xs font-bold hover:bg-neutral-200"
            >
              Cetak Struk 80mm (Opsional)
            </button>
          </div>
        </section>
      )}

      {/* Riwayat & Antrean Persetujuan Settlement */}
      <section className="border border-black p-4 space-y-3">
        <div className="flex items-center justify-between border-b border-black pb-2">
          <h3 className="text-sm font-bold uppercase">
            Daftar & Antrean Pencairan UMKM ({settlements.length})
          </h3>
          <button
            type="button"
            onClick={() => void load()}
            className="border border-black bg-white px-2.5 py-1 text-xs font-bold hover:bg-neutral-200"
          >
            Segarkan
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse border border-black text-xs">
            <thead>
              <tr className="border-b border-black bg-neutral-100">
                <th className="border-r border-black p-2 text-left">No. & Waktu</th>
                <th className="border-r border-black p-2 text-left">UMKM & Metode</th>
                <th className="border-r border-black p-2 text-right">Nominal</th>
                <th className="border-r border-black p-2 text-left">Pengaju</th>
                <th className="border-r border-black p-2 text-left">Status & Timer 30 Menit</th>
                <th className="p-2 text-left">Aksi & Serah Terima Loket</th>
              </tr>
            </thead>
            <tbody>
              {settlements.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-3 text-center">
                    Belum ada pengajuan pencairan UMKM.
                  </td>
                </tr>
              )}
              {settlements.map((s) => (
                <tr key={s.id} className="border-b border-black">
                  <td className="border-r border-black p-2 font-mono">
                    <div className="font-bold">{s.settlementNo}</div>
                    <div className="text-[11px]">{formatWib(s.createdAt)}</div>
                  </td>
                  <td className="border-r border-black p-2">
                    <strong>{s.umkmName}</strong>
                    <div className="font-mono text-[11px]">
                      {s.channel === 'REKENING_BANK'
                        ? 'TRANSFER BANK'
                        : 'CASH LOKET (MAKS 30 MENIT)'}
                    </div>
                    {s.note && <div className="text-[11px] italic">{s.note}</div>}
                  </td>
                  <td className="border-r border-black p-2 text-right font-mono font-bold">
                    {formatRupiah(s.amountRupiah)}
                  </td>
                  <td className="border-r border-black p-2">{s.requestedByName}</td>
                  <td className="border-r border-black p-2 text-[11px]">
                    <div className="font-mono font-bold">{getStatusBadgeLabel(s)}</div>
                    {s.status === 'SIAP_DIAMBIL' && s.pickupExpiresAt && (
                      <div className="mt-1 inline-block border border-black bg-neutral-100 px-1.5 py-0.5 font-mono font-bold">
                        Sisa: {formatCountdown(s.pickupExpiresAt, nowMs)}
                      </div>
                    )}
                    {s.digitalVoucherCode && (
                      <div className="font-mono mt-0.5">
                        Voucher: <strong>{s.digitalVoucherCode}</strong>
                      </div>
                    )}
                    {s.cashHandedOverAt && s.channel === 'KAS_PONDOK' && (
                      <div className="text-[10px]">
                        Diterima: {formatWib(s.cashHandedOverAt)}
                        {s.cashHandedOverByName ? ` (${s.cashHandedOverByName})` : ''}
                      </div>
                    )}
                    {s.rejectionReason && <div className="text-[11px] mt-0.5">{s.rejectionReason}</div>}
                  </td>
                  <td className="p-2">
                    {s.status === 'MENUNGGU' && canApprove ? (
                      s.requestedByUserId === user.id ? (
                        <span className="font-mono text-[11px]">
                          Menunggu staf/admin kedua (maker-checker)
                        </span>
                      ) : (
                        <div className="space-y-1">
                          <div className="flex gap-1">
                            <button
                              type="button"
                              onClick={() => handleApprove(s)}
                              className="border border-black bg-black px-2 py-1 text-[11px] font-bold text-white"
                            >
                              {s.channel === 'KAS_PONDOK'
                                ? 'Setujui (Mulai Timer 30m)'
                                : 'Setujui & Transfer'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleReject(s)}
                              className="border border-black px-2 py-1 text-[11px] font-bold"
                            >
                              Tolak
                            </button>
                          </div>
                          <input
                            type="text"
                            placeholder="Alasan tolak (jika ditolak)"
                            value={rejectReasons[s.id] ?? ''}
                            onChange={(e) =>
                              setRejectReasons((prev) => ({ ...prev, [s.id]: e.target.value }))
                            }
                            className="w-full border border-black px-1.5 py-0.5 text-[11px]"
                          />
                        </div>
                      )
                    ) : (
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[11px]">
                            {s.approvedByName ? `ACC: ${s.approvedByName}` : '-'}
                          </span>
                          {(s.status === 'SIAP_DIAMBIL' || s.status === 'DISETUJUI') && (
                            <button
                              type="button"
                              onClick={() => setActiveVoucher(s)}
                              className="border border-black bg-white px-2 py-0.5 text-[11px] font-bold hover:bg-neutral-200"
                            >
                              Lihat Surat Digital
                            </button>
                          )}
                        </div>
                        {s.status === 'SIAP_DIAMBIL' &&
                          s.channel === 'KAS_PONDOK' &&
                          canHandoverCash && (
                            <div className="flex flex-wrap gap-1 border-t border-black pt-1">
                              <input
                                type="text"
                                placeholder="Kode HP (opsional)"
                                value={handoverCodes[s.id] ?? ''}
                                onChange={(e) =>
                                  setHandoverCodes((prev) => ({
                                    ...prev,
                                    [s.id]: e.target.value.toUpperCase(),
                                  }))
                                }
                                className="w-28 border border-black px-1.5 py-0.5 font-mono text-[11px]"
                              />
                              <button
                                type="button"
                                onClick={() => handleHandoverCash(s)}
                                className="border border-black bg-black px-2 py-0.5 text-[11px] font-bold text-white"
                              >
                                Konfirmasi Uang Diserahkan
                              </button>
                            </div>
                          )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
