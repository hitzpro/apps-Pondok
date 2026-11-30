import { useEffect, useState } from 'react'
import {
  formatRupiah,
  formatWib,
  SIMULATED_BANKS,
  type SimulatedBank,
  type TopupStatus,
  type TopupType,
} from '@pondok/shared'
import { apiFetch, type PublicUser } from '../api.ts'

interface StudentOption {
  id: string
  nis: string
  fullName: string
  className: string
  vaNumber: string
  status: string
  balanceRupiah: number | null
}

interface TopupRow {
  id: string
  studentId: string
  studentName: string
  studentNis: string
  studentVaNumber?: string
  className: string
  type: TopupType
  amountRupiah: number
  uniqueCode: number
  totalTransferRupiah: number
  status: TopupStatus
  bankMutationRef: string | null
  proofNote: string | null
  rejectionReason: string | null
  requiresMakerChecker: boolean
  createdByName: string
  checkedByName: string | null
  receiptNo: string | null
  createdAt: string
  verifiedAt: string | null
}

interface BankMutationRow {
  id: string
  mutationRef: string
  amountRupiah: number
  description: string
  matchedTopupId: string | null
  importedAt: string
}

export function TopupPanel({ user }: { user: PublicUser }) {
  const [students, setStudents] = useState<StudentOption[]>([])
  const [topups, setTopups] = useState<TopupRow[]>([])
  const [mutations, setMutations] = useState<BankMutationRow[]>([])
  const [simulatorEnabled, setSimulatorEnabled] = useState(true)

  // Simulator VA (Otomatis ala API Bank / Midtrans)
  const [vaStudentId, setVaStudentId] = useState('')
  const [vaBank, setVaBank] = useState<SimulatedBank>('BSI')
  const [vaAmount, setVaAmount] = useState('300000')
  const [vaOutcome, setVaOutcome] = useState<'SETTLEMENT' | 'FAILED'>('SETTLEMENT')
  const [vaNote, setVaNote] = useState('')
  const [lastWebhookInfo, setLastWebhookInfo] = useState<string | null>(null)

  // Top-Up Tunai Loket
  const [cashStudentId, setCashStudentId] = useState('')
  const [cashAmount, setCashAmount] = useState('100000')
  const [cashNote, setCashNote] = useState('')

  // Cadangan Manual (tersembunyi di toggle)
  const [showManualBackup, setShowManualBackup] = useState(false)
  const [manualStudentId, setManualStudentId] = useState('')
  const [manualAmount, setManualAmount] = useState('100000')
  const [manualNote, setManualNote] = useState('')
  const [mutationCsv, setMutationCsv] = useState(
    'ref_mutasi,nominal,keterangan\nMUT-BSI-001,100123,Transfer wali murid',
  )
  const [verifyRefs, setVerifyRefs] = useState<Record<string, string>>({})

  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const canOperate = user.role === 'ADMIN_KEUANGAN' || user.role === 'STAF_KEUANGAN'

  async function load() {
    try {
      const [stuRes, topRes, simRes] = await Promise.all([
        apiFetch<{ students: StudentOption[] }>('/api/master/students'),
        apiFetch<{ topups: TopupRow[]; bankMutations: BankMutationRow[] }>('/api/topups'),
        apiFetch<{ simulatorEnabled: boolean }>('/api/topups/simulator-config'),
      ])
      const activeStudents = stuRes.students.filter((s) => s.status === 'AKTIF')
      setStudents(activeStudents)
      setSimulatorEnabled(simRes.simulatorEnabled)
      if (activeStudents[0]) {
        if (!vaStudentId) setVaStudentId(activeStudents[0].id)
        if (!cashStudentId) setCashStudentId(activeStudents[0].id)
        if (!manualStudentId) setManualStudentId(activeStudents[0].id)
      }
      setTopups(topRes.topups)
      setMutations(topRes.bankMutations)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat data top-up')
    }
  }

  useEffect(() => {
    void load()
  }, [user.id])

  const selectedVaStudent = students.find((s) => s.id === vaStudentId) ?? null

  async function handleSimulateVa(e: React.FormEvent) {
    e.preventDefault()
    if (!selectedVaStudent) return
    setMsg(null)
    setErr(null)
    setLastWebhookInfo(null)
    try {
      const res = await apiFetch<{
        simulated: boolean
        webhookPayload: { providerRef: string; vaNumber: string; bankCode: string; status: string }
        topup: TopupRow | null
      }>('/api/topups/simulate-va', {
        method: 'POST',
        body: JSON.stringify({
          vaNumber: selectedVaStudent.vaNumber,
          amountRupiah: Number(vaAmount),
          bankCode: vaBank,
          outcome: vaOutcome,
          senderNote: vaNote.trim() || undefined,
        }),
      })
      setVaNote('')
      if (res.topup?.status === 'TERVERIFIKASI') {
        setMsg(
          `Transfer VA otomatis berhasil! Saldo ${selectedVaStudent.fullName} langsung bertambah ${formatRupiah(Number(vaAmount))} (Kwitansi: ${res.topup.receiptNo}).`,
        )
      } else {
        setMsg(`Simulasi transfer gagal tercatat (${res.webhookPayload.status}). Saldo tidak berubah.`)
      }
      setLastWebhookInfo(
        `Webhook ${res.webhookPayload.bankCode} | VA ${res.webhookPayload.vaNumber} | Ref ${res.webhookPayload.providerRef} | Status: ${res.webhookPayload.status}`,
      )
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menyimulasikan transfer VA')
    }
  }

  async function handleCashTopup(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    setErr(null)
    try {
      const res = await apiFetch<{ topup: TopupRow }>('/api/topups', {
        method: 'POST',
        body: JSON.stringify({
          studentId: cashStudentId,
          type: 'TUNAI',
          amountRupiah: Number(cashAmount),
          proofNote: cashNote.trim() || undefined,
          idempotencyKey: `cash_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        }),
      })
      setCashNote('')
      if (res.topup.status === 'TERVERIFIKASI') {
        setMsg(`Top-up tunai loket berhasil! No. Kwitansi: ${res.topup.receiptNo}`)
      } else {
        setMsg(
          'Top-up tunai melebihi batas harian tanpa pengawasan, menunggu persetujuan staf kedua / admin.',
        )
      }
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memproses top-up tunai')
    }
  }

  async function handleManualTransferCreate(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    setErr(null)
    try {
      const res = await apiFetch<{ topup: TopupRow }>('/api/topups', {
        method: 'POST',
        body: JSON.stringify({
          studentId: manualStudentId,
          type: 'TRANSFER',
          amountRupiah: Number(manualAmount),
          proofNote: manualNote.trim() || undefined,
          idempotencyKey: `manual_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        }),
      })
      setManualNote('')
      setMsg(
        `Permintaan transfer manual dibuat. Kode unik: ${res.topup.uniqueCode} — Total transfer: ${formatRupiah(res.topup.totalTransferRupiah)}`,
      )
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal membuat transfer manual')
    }
  }

  async function handleVerify(t: TopupRow) {
    setMsg(null)
    setErr(null)
    try {
      const ref = verifyRefs[t.id] || t.bankMutationRef || undefined
      await apiFetch(`/api/topups/${t.id}/verify`, {
        method: 'POST',
        body: JSON.stringify({ bankMutationRef: ref }),
      })
      setMsg('Top-up diverifikasi dan dicatat ke buku kas.')
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memverifikasi top-up')
    }
  }

  async function handleReject(t: TopupRow) {
    setMsg(null)
    setErr(null)
    try {
      await apiFetch(`/api/topups/${t.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Ditolak oleh petugas keuangan' }),
      })
      setMsg('Top-up ditolak.')
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menolak top-up')
    }
  }

  async function handleImportMutations(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    setErr(null)
    try {
      const res = await apiFetch<{ imported: number; matchedCount: number }>(
        '/api/topups/bank-mutations/import',
        {
          method: 'POST',
          body: JSON.stringify({ csvText: mutationCsv }),
        },
      )
      setMsg(
        `Mutasi bank diimpor: ${res.imported} baris (${res.matchedCount} cocok dengan kode unik transfer).`,
      )
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengimpor mutasi bank')
    }
  }

  return (
    <div className="space-y-6">
      {msg && <div className="border border-black bg-neutral-100 p-3 text-sm">{msg}</div>}
      {err && <div className="border border-black bg-neutral-100 p-3 text-sm font-bold">{err}</div>}

      {canOperate && (
        <section className="border-2 border-black p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black pb-2">
            <div>
              <h3 className="text-sm font-bold uppercase">
                Top-Up Tunai di Loket (Bayar Cash / Uang Kertas)
              </h3>
              <p className="mt-1 text-xs">
                Loket Keuangan pondok khusus melayani penyetoran uang tunai (cash). Untuk top-up
                melalui Transfer Bank / Virtual Account, nantinya dilakukan langsung lewat{' '}
                <strong>Panel User Orang Tua</strong>.
              </p>
            </div>
            <span className="border border-black bg-black px-2 py-0.5 font-mono text-[11px] font-bold text-white">
              FOKUS LOKET CASH
            </span>
          </div>

          <form onSubmit={handleCashTopup} className="grid gap-3 md:grid-cols-3">
            <div>
              <label className="block text-xs font-bold uppercase">Santri Aktif</label>
              <select
                required
                value={cashStudentId}
                onChange={(e) => setCashStudentId(e.target.value)}
                className="mt-1 w-full border border-black bg-white px-2 py-1.5 text-sm"
              >
                <option value="">Pilih Santri</option>
                {students.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.fullName} ({s.nis}) — {s.className} [Saldo:{' '}
                    {formatRupiah(s.balanceRupiah ?? 0)}]
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold uppercase">Nominal Tunai (Rp)</label>
              <input
                type="number"
                min={1000}
                step={500}
                required
                value={cashAmount}
                onChange={(e) => setCashAmount(e.target.value)}
                className="mt-1 w-full border border-black px-2 py-1.5 font-mono text-sm"
              />
              <div className="mt-1.5 flex flex-wrap gap-1">
                {[50000, 100000, 200000, 500000].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setCashAmount(String(preset))}
                    className="border border-black px-2 py-0.5 font-mono text-[11px] hover:bg-neutral-200"
                  >
                    {formatRupiah(preset)}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold uppercase">Catatan (Opsional)</label>
              <input
                type="text"
                value={cashNote}
                onChange={(e) => setCashNote(e.target.value)}
                placeholder="Titipan wali langsung di loket"
                className="mt-1 w-full border border-black px-2 py-1.5 text-sm"
              />
            </div>
            <div className="md:col-span-3">
              <button
                type="submit"
                className="border border-black bg-black px-5 py-2 text-xs font-bold text-white hover:bg-neutral-800"
              >
                Terima Uang Cash & Catat Top-Up Santri
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Simulasi Panel Orang Tua (VA) & Cadangan Manual (Dilipat secara default) */}
      {canOperate && (
        <section className="border border-black p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-xs font-bold uppercase">
                Simulasi Transfer Panel Ortu (VA) & Cara Manual
              </span>
              <span className="ml-2 text-xs">
                (Disembunyikan agar loket fokus cash — buka hanya saat uji coba webhook transfer
                bank / impor mutasi CSV)
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowManualBackup((v) => !v)}
              className="border border-black px-3 py-1 text-xs font-bold hover:bg-neutral-200"
            >
              {showManualBackup ? 'Tutup Simulasi Transfer' : 'Buka Simulasi Transfer / Manual'}
            </button>
          </div>

          {showManualBackup && (
            <div className="mt-4 space-y-6 border-t border-black pt-4">
              <div className="border border-black p-4">
                <div className="flex items-center justify-between border-b border-black pb-2">
                  <h4 className="text-xs font-bold uppercase">
                    Simulator Transfer Bank — Calon Panel Orang Tua (Virtual Account Tetap)
                  </h4>
                  <span className="border border-black px-2 py-0.5 font-mono text-[11px]">
                    {simulatorEnabled ? 'MODE SIMULASI' : 'NONAKTIF'}
                  </span>
                </div>
                {simulatorEnabled ? (
                  <form onSubmit={handleSimulateVa} className="mt-3 space-y-3">
                    <div className="grid gap-3 md:grid-cols-2">
                      <div>
                        <label className="block text-xs font-bold uppercase">
                          Pilih Santri & Nomor VA Tetapnya
                        </label>
                        <select
                          required
                          value={vaStudentId}
                          onChange={(e) => setVaStudentId(e.target.value)}
                          className="mt-1 w-full border border-black px-2 py-1.5 text-sm"
                        >
                          <option value="">Pilih Santri</option>
                          {students.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.vaNumber} — {s.fullName} ({s.className}) [Saldo:{' '}
                              {formatRupiah(s.balanceRupiah ?? 0)}]
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-xs font-bold uppercase">Bank Pengirim</label>
                          <select
                            value={vaBank}
                            onChange={(e) => setVaBank(e.target.value as SimulatedBank)}
                            className="mt-1 w-full border border-black px-2 py-1.5 text-sm"
                          >
                            {SIMULATED_BANKS.map((b) => (
                              <option key={b} value={b}>
                                {b} Virtual Account
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-bold uppercase">Nominal (Rp)</label>
                          <input
                            type="number"
                            min={1000}
                            step={500}
                            required
                            value={vaAmount}
                            onChange={(e) => setVaAmount(e.target.value)}
                            className="mt-1 w-full border border-black px-2 py-1.5 font-mono text-sm"
                          />
                        </div>
                      </div>
                    </div>

                    {selectedVaStudent && (
                      <div className="border border-black bg-neutral-100 p-2 font-mono text-xs">
                        Nomor VA Tujuan: <strong>{selectedVaStudent.vaNumber}</strong> (a.n.{' '}
                        {selectedVaStudent.fullName})
                      </div>
                    )}

                    <div className="grid gap-2 md:grid-cols-3">
                      <div>
                        <label className="block text-xs font-bold uppercase">Skenario</label>
                        <select
                          value={vaOutcome}
                          onChange={(e) => setVaOutcome(e.target.value as 'SETTLEMENT' | 'FAILED')}
                          className="mt-1 w-full border border-black px-2 py-1.5 text-xs"
                        >
                          <option value="SETTLEMENT">Transfer Berhasil (Masuk Otomatis)</option>
                          <option value="FAILED">Transfer Gagal / Dibatalkan</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-bold uppercase">Berita (Opsional)</label>
                        <input
                          type="text"
                          value={vaNote}
                          onChange={(e) => setVaNote(e.target.value)}
                          placeholder="Uang saku bulan ini"
                          className="mt-1 w-full border border-black px-2 py-1.5 text-xs"
                        />
                      </div>
                      <div className="flex items-end">
                        <button
                          type="submit"
                          disabled={!selectedVaStudent}
                          className="w-full border border-black bg-black px-4 py-2 text-xs font-bold text-white hover:bg-neutral-800 disabled:opacity-50"
                        >
                          Simulasikan Transfer VA Masuk
                        </button>
                      </div>
                    </div>
                  </form>
                ) : (
                  <p className="mt-3 border border-black p-3 text-xs">
                    Mode simulator dimatikan. Transfer VA hanya diproses dari webhook bank resmi.
                  </p>
                )}

                {lastWebhookInfo && (
                  <div className="mt-3 border border-black bg-neutral-100 p-2 font-mono text-[11px]">
                    <strong>Log Sinyal Bank:</strong> {lastWebhookInfo}
                  </div>
                )}
              </div>

              <div className="grid gap-6 md:grid-cols-2">
                <form onSubmit={handleManualTransferCreate} className="space-y-2 border border-black p-3">
                  <h4 className="border-b border-black pb-1 text-xs font-bold uppercase">
                    Buat Pengajuan Transfer Manual (Kode Unik 3 Digit)
                  </h4>
                  <select
                    required
                    value={manualStudentId}
                    onChange={(e) => setManualStudentId(e.target.value)}
                    className="w-full border border-black px-2 py-1 text-xs"
                  >
                    {students.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.fullName} ({s.nis})
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={1000}
                    step={500}
                    required
                    value={manualAmount}
                    onChange={(e) => setManualAmount(e.target.value)}
                    className="w-full border border-black px-2 py-1 font-mono text-xs"
                  />
                  <input
                    type="text"
                    value={manualNote}
                    onChange={(e) => setManualNote(e.target.value)}
                    placeholder="Catatan pengirim"
                    className="w-full border border-black px-2 py-1 text-xs"
                  />
                  <button
                    type="submit"
                    className="border border-black bg-black px-3 py-1.5 text-xs font-bold text-white"
                  >
                    Buat Kode Unik Manual
                  </button>
                </form>

                <form onSubmit={handleImportMutations} className="space-y-2 border border-black p-3">
                  <h4 className="border-b border-black pb-1 text-xs font-bold uppercase">
                    Impor Mutasi Bank CSV (Cadangan)
                  </h4>
                  <textarea
                    rows={4}
                    value={mutationCsv}
                    onChange={(e) => setMutationCsv(e.target.value)}
                    className="w-full border border-black p-2 font-mono text-xs"
                  />
                  <button
                    type="submit"
                    className="border border-black bg-black px-3 py-1.5 text-xs font-bold text-white"
                  >
                    Impor & Cocokkan Mutasi CSV
                  </button>
                  {mutations.length > 0 && (
                    <p className="font-mono text-[11px]">
                      Mutasi CSV tersimpan: {mutations.length} baris.
                    </p>
                  )}
                </form>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Daftar Riwayat Top-Up */}
      <section className="border border-black p-4">
        <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
          Riwayat & Antrean Top-Up ({topups.length})
        </h3>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse border border-black text-xs">
            <thead>
              <tr className="border-b border-black bg-neutral-100">
                <th className="border-r border-black p-2 text-left">Waktu (WIB)</th>
                <th className="border-r border-black p-2 text-left">Santri & VA</th>
                <th className="border-r border-black p-2 text-left">Jalur</th>
                <th className="border-r border-black p-2 text-right">Nominal</th>
                <th className="border-r border-black p-2 text-left">Status & Kwitansi</th>
                <th className="p-2 text-left">Pemroses</th>
              </tr>
            </thead>
            <tbody>
              {topups.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-3 text-center">
                    Belum ada transaksi top-up.
                  </td>
                </tr>
              )}
              {topups.map((t) => (
                <tr key={t.id} className="border-b border-black">
                  <td className="border-r border-black p-2 font-mono">{formatWib(t.createdAt)}</td>
                  <td className="border-r border-black p-2">
                    <strong>{t.studentName}</strong> ({t.studentNis})
                    <div className="font-mono text-[11px]">
                      {t.className} {t.studentVaNumber ? `| VA: ${t.studentVaNumber}` : ''}
                    </div>
                  </td>
                  <td className="border-r border-black p-2 font-mono">
                    {t.type === 'TRANSFER_VA' ? 'VA OTOMATIS' : t.type}
                    {t.requiresMakerChecker && (
                      <div className="mt-0.5 border border-black px-1 text-[10px]">
                        PERLU 2 STAF
                      </div>
                    )}
                  </td>
                  <td className="border-r border-black p-2 text-right font-mono">
                    <div>{formatRupiah(t.amountRupiah)}</div>
                    {t.type === 'TRANSFER' && (
                      <div className="text-[11px] font-bold">
                        Total: {formatRupiah(t.totalTransferRupiah)} (kode {t.uniqueCode})
                      </div>
                    )}
                  </td>
                  <td className="border-r border-black p-2 font-mono">
                    <div className="font-bold">{t.status}</div>
                    {t.receiptNo && <div className="text-[11px]">{t.receiptNo}</div>}
                    {t.bankMutationRef && <div className="text-[11px]">Ref: {t.bankMutationRef}</div>}
                    {t.rejectionReason && (
                      <div className="text-[11px]">Alasan: {t.rejectionReason}</div>
                    )}
                  </td>
                  <td className="p-2">
                    {canOperate && t.status === 'MENUNGGU' ? (
                      <div className="space-y-1">
                        {t.type === 'TRANSFER' && !t.bankMutationRef && (
                          <input
                            type="text"
                            placeholder="Ref Mutasi Bank"
                            value={verifyRefs[t.id] ?? ''}
                            onChange={(e) =>
                              setVerifyRefs((prev) => ({ ...prev, [t.id]: e.target.value }))
                            }
                            className="w-full border border-black px-1.5 py-0.5 font-mono text-xs"
                          />
                        )}
                        <div className="flex gap-1">
                          <button
                            type="button"
                            onClick={() => handleVerify(t)}
                            className="border border-black bg-black px-2 py-1 text-[11px] font-bold text-white"
                          >
                            Verifikasi
                          </button>
                          <button
                            type="button"
                            onClick={() => handleReject(t)}
                            className="border border-black px-2 py-1 text-[11px] font-bold"
                          >
                            Tolak
                          </button>
                        </div>
                      </div>
                    ) : (
                      <span className="font-mono text-[11px]">
                        {t.type === 'TRANSFER_VA'
                          ? `Otomatis API Bank (${t.createdByName})`
                          : `Input: ${t.createdByName}${t.checkedByName ? ` | Cek: ${t.checkedByName}` : ''}`}
                      </span>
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
