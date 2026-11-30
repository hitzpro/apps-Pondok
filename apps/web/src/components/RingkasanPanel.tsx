import { useEffect, useState } from 'react'
import { formatRupiah } from '@pondok/shared'
import { apiFetch, type PublicUser } from '../api.ts'

interface SummaryResponse {
  goldenRule: {
    totalDompetSantri: number
    totalDompetKolektif: number
    totalHakUmkm: number
    totalLiabilities: number
    totalKasPondok: number
    totalRekeningBank: number
    totalUangMuka: number
    totalAssets: number
    discrepancy: number
    isBalanced: boolean
  }
  policy: {
    defaultDailyLimitRupiah: number
    topupMakerCheckerThresholdRupiah: number
    largeTransactionThresholdRupiah: number
  }
}

export function RingkasanPanel({
  user,
  onRefreshGlobal,
}: {
  user: PublicUser
  onRefreshGlobal: () => void
}) {
  const [summary, setSummary] = useState<SummaryResponse | null>(null)
  const [defaultLimit, setDefaultLimit] = useState('')
  const [makerThreshold, setMakerThreshold] = useState('')
  const [largeThreshold, setLargeThreshold] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const canViewSummary = user.role !== 'WALI_KELAS' && user.role !== 'UMKM'
  const canEditPolicy = user.role === 'ADMIN_KEUANGAN' || user.role === 'PIMPINAN'

  async function load() {
    if (!canViewSummary) return
    try {
      const data = await apiFetch<SummaryResponse>('/api/ledger/summary')
      setSummary(data)
      setDefaultLimit(String(data.policy.defaultDailyLimitRupiah))
      setMakerThreshold(String(data.policy.topupMakerCheckerThresholdRupiah))
      setLargeThreshold(String(data.policy.largeTransactionThresholdRupiah))
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat ringkasan')
    }
  }

  useEffect(() => {
    void load()
  }, [user.role])

  async function handleSavePolicy(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    setErr(null)
    try {
      await apiFetch('/api/ledger/policy', {
        method: 'PATCH',
        body: JSON.stringify({
          defaultDailyLimitRupiah: Number(defaultLimit),
          topupMakerCheckerThresholdRupiah: Number(makerThreshold),
          largeTransactionThresholdRupiah: Number(largeThreshold),
        }),
      })
      setMsg('Parameter kebijakan Fase 0.5 tersimpan.')
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menyimpan kebijakan')
    }
  }

  async function handleSeedPilot() {
    setMsg(null)
    setErr(null)
    try {
      const res = await apiFetch<{ studentsCount: number }>('/api/master/seed-pilot', {
        method: 'POST',
      })
      setMsg(`Berhasil memuat 1 kelas pilot dan ${res.studentsCount} santri contoh.`)
      onRefreshGlobal()
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat data pilot')
    }
  }

  if (!canViewSummary) {
    return (
      <section className="border border-black p-4">
        <h2 className="text-base font-bold uppercase">Ringkasan Peran ({user.role})</h2>
        <p className="mt-2 text-sm">
          Anda masuk sebagai <strong>{user.fullName}</strong> ({user.role}). Gunakan tab menu di
          atas sesuai ruang lingkup akses Anda.
        </p>
      </section>
    )
  }

  return (
    <div className="space-y-6">
      {msg && <div className="border border-black bg-neutral-100 p-3 text-sm">{msg}</div>}
      {err && <div className="border border-black bg-neutral-100 p-3 text-sm font-bold">{err}</div>}

      {user.role === 'ADMIN_KEUANGAN' && (
        <section className="border border-black p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold uppercase">Inisialisasi Cepat Kelas Pilot</h2>
            <p className="text-xs">
              Membuat 1 tahun ajaran, 1 kelas pilot (7A Putra), 1 akun wali kelas, dan 5 santri jika
              master data masih kosong.
            </p>
          </div>
          <button
            type="button"
            onClick={handleSeedPilot}
            className="border border-black bg-black px-4 py-2 text-xs font-bold text-white hover:bg-neutral-800"
          >
            Muat Data Contoh Pilot
          </button>
        </section>
      )}

      {summary && (
        <section className="border border-black p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black pb-2">
            <h2 className="text-base font-bold uppercase">Aturan Emas Ledger</h2>
            <span className="border border-black px-2 py-0.5 font-mono text-xs font-bold">
              {summary.goldenRule.isBalanced ? 'SEIMBANG (SELISIH Rp 0)' : 'TIDAK SEIMBANG'}
            </span>
          </div>

          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <table className="w-full border-collapse border border-black text-sm">
              <thead>
                <tr className="border-b border-black bg-neutral-100">
                  <th className="p-2 text-left">Kewajiban (Sisi Dompet)</th>
                  <th className="p-2 text-right font-mono">Nominal</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-b border-black">
                  <td className="p-2">Total Dompet Santri</td>
                  <td className="p-2 text-right font-mono">
                    {formatRupiah(summary.goldenRule.totalDompetSantri)}
                  </td>
                </tr>
                <tr className="border-b border-black">
                  <td className="p-2">Total Dompet Kolektif (Fase 8)</td>
                  <td className="p-2 text-right font-mono">
                    {formatRupiah(summary.goldenRule.totalDompetKolektif)}
                  </td>
                </tr>
                <tr className="border-b border-black">
                  <td className="p-2">Total Hak UMKM</td>
                  <td className="p-2 text-right font-mono">
                    {formatRupiah(summary.goldenRule.totalHakUmkm)}
                  </td>
                </tr>
                <tr className="bg-neutral-100 font-bold">
                  <td className="p-2">Total Kewajiban</td>
                  <td className="p-2 text-right font-mono">
                    {formatRupiah(summary.goldenRule.totalLiabilities)}
                  </td>
                </tr>
              </tbody>
            </table>

            <table className="w-full border-collapse border border-black text-sm">
              <thead>
                <tr className="border-b border-black bg-neutral-100">
                  <th className="p-2 text-left">Aset Riil (Kas & Bank)</th>
                  <th className="p-2 text-right font-mono">Nominal</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-b border-black">
                  <td className="p-2">Kas Pondok (Loket)</td>
                  <td className="p-2 text-right font-mono">
                    {formatRupiah(summary.goldenRule.totalKasPondok)}
                  </td>
                </tr>
                <tr className="border-b border-black">
                  <td className="p-2">Rekening Bank Lembaga</td>
                  <td className="p-2 text-right font-mono">
                    {formatRupiah(summary.goldenRule.totalRekeningBank)}
                  </td>
                </tr>
                <tr className="border-b border-black">
                  <td className="p-2">Uang Muka Kegiatan (Fase 8)</td>
                  <td className="p-2 text-right font-mono">
                    {formatRupiah(summary.goldenRule.totalUangMuka)}
                  </td>
                </tr>
                <tr className="bg-neutral-100 font-bold">
                  <td className="p-2">Total Aset Riil</td>
                  <td className="p-2 text-right font-mono">
                    {formatRupiah(summary.goldenRule.totalAssets)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mt-3 font-mono text-xs">
            Selisih Rekonsiliasi: {formatRupiah(summary.goldenRule.discrepancy)}
          </p>
        </section>
      )}

      {summary && (
        <section className="border border-black p-4">
          <h2 className="border-b border-black pb-2 text-base font-bold uppercase">
            Parameter Kebijakan Awal (Fase 0.5)
          </h2>
          <form onSubmit={handleSavePolicy} className="mt-4 grid gap-4 md:grid-cols-3">
            <div>
              <label className="block text-xs font-bold uppercase">Limit Harian Default (Rp)</label>
              <input
                type="number"
                disabled={!canEditPolicy}
                value={defaultLimit}
                onChange={(e) => setDefaultLimit(e.target.value)}
                className="mt-1 w-full border border-black px-3 py-2 font-mono text-sm disabled:bg-neutral-100"
              />
            </div>
            <div>
              <label className="block text-xs font-bold uppercase">
                Ambang Maker-Checker Top-Up (Rp)
              </label>
              <input
                type="number"
                disabled={!canEditPolicy}
                value={makerThreshold}
                onChange={(e) => setMakerThreshold(e.target.value)}
                className="mt-1 w-full border border-black px-3 py-2 font-mono text-sm disabled:bg-neutral-100"
              />
            </div>
            <div>
              <label className="block text-xs font-bold uppercase">
                Ambang Transaksi Besar (Rp)
              </label>
              <input
                type="number"
                disabled={!canEditPolicy}
                value={largeThreshold}
                onChange={(e) => setLargeThreshold(e.target.value)}
                className="mt-1 w-full border border-black px-3 py-2 font-mono text-sm disabled:bg-neutral-100"
              />
            </div>
            {canEditPolicy && (
              <div className="md:col-span-3">
                <button
                  type="submit"
                  className="border border-black bg-black px-4 py-2 text-xs font-bold text-white hover:bg-neutral-800"
                >
                  Simpan Parameter Kebijakan
                </button>
              </div>
            )}
          </form>
        </section>
      )}
    </div>
  )
}
