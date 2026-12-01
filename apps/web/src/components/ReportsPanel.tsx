import { useEffect, useState } from 'react'
import { formatRupiah, formatWib } from '@pondok/shared'
import { apiFetch, type PublicUser } from '../api.ts'

interface FinancialReportResponse {
  generatedAt: string
  goldenRule: {
    totalLiabilitiesRupiah: number
    totalAssetsRupiah: number
    discrepancyRupiah: number
    isBalanced: boolean
  }
  trialBalance: Array<{
    accountType: string
    accountCount: number
    totalBalanceRupiah: number
  }>
  cashVsBankFlow: {
    cashTopupRupiah: number
    bankTopupRupiah: number
    cashSettlementOutRupiah: number
    bankSettlementOutRupiah: number
    cashCollectiveOutRupiah: number
    bankCollectiveOutRupiah: number
  }
  umkmRecap: Array<{
    umkmId: string
    name: string
    category: string
    studentSalesCount: number
    studentSalesRupiah: number
    voidCount: number
    cashNonStudentRupiah: number
    settledTotalRupiah: number
    outstandingBalanceRupiah: number
  }>
  collectiveRecap: Array<{
    id: string
    name: string
    collectedTotalRupiah: number
    withdrawnTotalRupiah: number
    currentBalanceRupiah: number
  }>
  readiness: {
    persistenceMode: 'postgresql' | 'memory'
    databaseUrlConfigured: boolean
    totp2faEnabled: boolean
    paymentSimulatorEnabled: boolean
    bankWebhookSecretConfigured: boolean
    waGatewayConfigured: boolean
    photoStorageMode: 'disk' | 'inline'
  }
}

function escapeCsvCell(val: string | number): string {
  const s = String(val)
  if (s.includes(';') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

export function ReportsPanel({ user }: { user: PublicUser }) {
  const [report, setReport] = useState<FinancialReportResponse | null>(null)
  const [err, setErr] = useState<string | null>(null)

  async function load() {
    try {
      const res = await apiFetch<FinancialReportResponse>('/api/reports/financial')
      setReport(res)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat laporan keuangan pondok')
    }
  }

  useEffect(() => {
    void load()
  }, [user.id])

  function handleExportCsv() {
    if (!report) return
    const lines: string[] = []
    lines.push('LAPORAN KEUANGAN PONDOK TRX')
    lines.push(`Waktu Cetak;${formatWib(report.generatedAt)}`)
    lines.push(`Status Golden Rule;${report.goldenRule.isBalanced ? 'SEIMBANG' : 'SELISIH'}`)
    lines.push('')
    lines.push('NERACA SALDO (TRIAL BALANCE)')
    lines.push('Jenis Akun;Jumlah Akun;Total Saldo (Rp)')
    for (const row of report.trialBalance) {
      lines.push([row.accountType, row.accountCount, row.totalBalanceRupiah].map(escapeCsvCell).join(';'))
    }
    lines.push('')
    lines.push('REKAP OMZET & PENCAIRAN UMKM')
    lines.push(
      'Unit UMKM;Kategori;Transaksi Santri;Omzet Santri (Rp);Void;Tunai Non-Santri (Rp);Sudah Dicairkan (Rp);Sisa Hak Tagih (Rp)',
    )
    for (const u of report.umkmRecap) {
      lines.push(
        [
          u.name,
          u.category,
          u.studentSalesCount,
          u.studentSalesRupiah,
          u.voidCount,
          u.cashNonStudentRupiah,
          u.settledTotalRupiah,
          u.outstandingBalanceRupiah,
        ]
          .map(escapeCsvCell)
          .join(';'),
      )
    }
    lines.push('')
    lines.push('REKAP DOMPET KEGIATAN')
    lines.push('Nama Kegiatan;Total Masuk (Rp);Total Dicairkan (Rp);Saldo Tersisa (Rp)')
    for (const c of report.collectiveRecap) {
      lines.push(
        [c.name, c.collectedTotalRupiah, c.withdrawnTotalRupiah, c.currentBalanceRupiah]
          .map(escapeCsvCell)
          .join(';'),
      )
    }

    const csvContent = '\uFEFF' + lines.join('\n')
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `laporan-pondok-trx-${report.generatedAt.slice(0, 10)}.csv`
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }

  if (err) {
    return <div className="border border-black bg-neutral-100 p-3 text-sm font-bold">{err}</div>
  }

  if (!report) {
    return (
      <div className="border border-black p-4 font-mono text-xs">
        Menyusun laporan keuangan & status kesiapan produksi...
      </div>
    )
  }

  return (
    <div className="space-y-6 text-xs">
      {/* Toolbar Ekspor & Cetak */}
      <section className="border border-black bg-neutral-100 p-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-bold uppercase">Laporan Yayasan & Kesiapan Produksi</div>
          <div className="font-mono text-[11px]">
            Diperbarui: {formatWib(report.generatedAt)} · Neraca:{' '}
            <strong>{report.goldenRule.isBalanced ? 'SEIMBANG (0 SELISIH)' : 'PERLU PERIKSA'}</strong>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="border border-black bg-black px-3 py-1.5 font-bold text-white"
          >
            Ekspor Excel (.csv)
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="border border-black bg-white px-3 py-1.5 font-bold hover:bg-neutral-200"
          >
            Cetak Laporan / PDF
          </button>
          <button
            type="button"
            onClick={() => void load()}
            className="border border-black bg-white px-3 py-1.5 font-bold hover:bg-neutral-200"
          >
            Segarkan
          </button>
        </div>
      </section>

      {/* Checklist Kesiapan Produksi */}
      <section className="border border-black p-4 space-y-2">
        <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
          Checklist Kesiapan Server Produksi (.env)
        </h3>
        <div className="grid gap-2 md:grid-cols-3 font-mono text-[11px]">
          <div className="border border-black p-2">
            <div>Persistensi Database:</div>
            <strong>
              {report.readiness.persistenceMode === 'postgresql'
                ? 'POSTGRESQL AKTIF (PERMANEN)'
                : 'MEMORI RAM (PILOT/LOKAL)'}
            </strong>
          </div>
          <div className="border border-black p-2">
            <div>2FA Google Authenticator (TOTP):</div>
            <strong>
              {report.readiness.totp2faEnabled
                ? 'AKTIF WAJIB (PRODUKSI)'
                : 'NONAKTIF SEMENTARA (MODE LOKAL)'}
            </strong>
          </div>
          <div className="border border-black p-2">
            <div>Simulator Pembayaran VA:</div>
            <strong>
              {report.readiness.paymentSimulatorEnabled
                ? 'AKTIF (PILOT/UJI COBA)'
                : 'NONAKTIF (BANK RESMI SAJA)'}
            </strong>
          </div>
          <div className="border border-black p-2">
            <div>Secret Webhook Bank Resmi:</div>
            <strong>
              {report.readiness.bankWebhookSecretConfigured ? 'TERPASANG' : 'BELUM DISET'}
            </strong>
          </div>
          <div className="border border-black p-2">
            <div>WhatsApp Gateway Eksternal:</div>
            <strong>
              {report.readiness.waGatewayConfigured ? 'TERPASANG' : 'SIMULASI ANTREAN LOKAL'}
            </strong>
          </div>
          <div className="border border-black p-2">
            <div>Penyimpanan Foto Santri:</div>
            <strong>
              {report.readiness.photoStorageMode === 'disk'
                ? 'DISK FOLDER TERPISAH'
                : 'INLINE / URL'}
            </strong>
          </div>
        </div>
      </section>

      {/* Neraca Saldo & Arus Kas */}
      <div className="grid gap-6 md:grid-cols-2">
        <section className="border border-black p-4 space-y-2">
          <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
            Neraca Saldo (Trial Balance)
          </h3>
          <table className="w-full border-collapse border border-black">
            <thead>
              <tr className="border-b border-black bg-neutral-100">
                <th className="border-r border-black p-2 text-left">Jenis Akun</th>
                <th className="border-r border-black p-2 text-right">Akun</th>
                <th className="p-2 text-right">Total Saldo</th>
              </tr>
            </thead>
            <tbody>
              {report.trialBalance.map((row) => (
                <tr key={row.accountType} className="border-b border-black">
                  <td className="border-r border-black p-2 font-mono">{row.accountType}</td>
                  <td className="border-r border-black p-2 text-right font-mono">{row.accountCount}</td>
                  <td className="p-2 text-right font-mono font-bold">
                    {formatRupiah(row.totalBalanceRupiah)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="border border-black p-4 space-y-2">
          <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
            Arus Kas Loket Tunai vs Rekening Bank
          </h3>
          <table className="w-full border-collapse border border-black">
            <thead>
              <tr className="border-b border-black bg-neutral-100">
                <th className="border-r border-black p-2 text-left">Kategori Arus</th>
                <th className="border-r border-black p-2 text-right">Kas Tunai Loket</th>
                <th className="p-2 text-right">Rekening Bank</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-b border-black">
                <td className="border-r border-black p-2">Top-Up Saldo Santri Masuk</td>
                <td className="border-r border-black p-2 text-right font-mono">
                  {formatRupiah(report.cashVsBankFlow.cashTopupRupiah)}
                </td>
                <td className="p-2 text-right font-mono">
                  {formatRupiah(report.cashVsBankFlow.bankTopupRupiah)}
                </td>
              </tr>
              <tr className="border-b border-black">
                <td className="border-r border-black p-2">Pencairan Hak UMKM Keluar</td>
                <td className="border-r border-black p-2 text-right font-mono">
                  {formatRupiah(report.cashVsBankFlow.cashSettlementOutRupiah)}
                </td>
                <td className="p-2 text-right font-mono">
                  {formatRupiah(report.cashVsBankFlow.bankSettlementOutRupiah)}
                </td>
              </tr>
              <tr className="border-b border-black">
                <td className="border-r border-black p-2">Pencairan Dana Kegiatan Keluar</td>
                <td className="border-r border-black p-2 text-right font-mono">
                  {formatRupiah(report.cashVsBankFlow.cashCollectiveOutRupiah)}
                </td>
                <td className="p-2 text-right font-mono">
                  {formatRupiah(report.cashVsBankFlow.bankCollectiveOutRupiah)}
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>

      {/* Rekap UMKM */}
      <section className="border border-black p-4 space-y-2">
        <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
          Rekap Omzet & Pencairan per Unit UMKM ({report.umkmRecap.length})
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse border border-black">
            <thead>
              <tr className="border-b border-black bg-neutral-100">
                <th className="border-r border-black p-2 text-left">Unit UMKM</th>
                <th className="border-r border-black p-2 text-right">Jml Tx</th>
                <th className="border-r border-black p-2 text-right">Omzet Santri</th>
                <th className="border-r border-black p-2 text-right">Tunai Non-Santri</th>
                <th className="border-r border-black p-2 text-right">Sudah Dicairkan</th>
                <th className="p-2 text-right">Sisa Hak Tagih</th>
              </tr>
            </thead>
            <tbody>
              {report.umkmRecap.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-3 text-center">
                    Belum ada unit UMKM terdaftar.
                  </td>
                </tr>
              )}
              {report.umkmRecap.map((u) => (
                <tr key={u.umkmId} className="border-b border-black">
                  <td className="border-r border-black p-2">
                    <strong>{u.name}</strong> ({u.category})
                  </td>
                  <td className="border-r border-black p-2 text-right font-mono">
                    {u.studentSalesCount} ({u.voidCount} void)
                  </td>
                  <td className="border-r border-black p-2 text-right font-mono">
                    {formatRupiah(u.studentSalesRupiah)}
                  </td>
                  <td className="border-r border-black p-2 text-right font-mono">
                    {formatRupiah(u.cashNonStudentRupiah)}
                  </td>
                  <td className="border-r border-black p-2 text-right font-mono">
                    {formatRupiah(u.settledTotalRupiah)}
                  </td>
                  <td className="p-2 text-right font-mono font-bold">
                    {formatRupiah(u.outstandingBalanceRupiah)}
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
