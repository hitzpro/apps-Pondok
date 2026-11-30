import { useEffect, useState } from 'react'
import { formatRupiah, formatWib } from '@pondok/shared'
import { apiFetch, type PublicUser } from '../api.ts'

interface LedgerAccountRow {
  id: string
  type: string
  ownerId: string
  label: string
  balanceRupiah: number
}

interface JournalEntryRow {
  id: string
  accountId: string
  accountLabel: string
  direction: 'DEBIT' | 'KREDIT'
  amountRupiah: number
}

interface JournalRow {
  id: string
  idempotencyKey: string
  referenceType: string
  referenceId: string
  description: string
  reason: string | null
  createdByName: string
  approvedByName: string | null
  reversalOfJournalId: string | null
  createdAt: string
  entries: JournalEntryRow[]
}

interface ReversalRequestRow {
  id: string
  journalId: string
  reason: string
  requestedByUserId: string
  requestedByName: string
  approvedByName: string | null
  reversalJournalId: string | null
  status: 'MENUNGGU' | 'DISETUJUI' | 'DITOLAK'
  rejectionReason: string | null
  createdAt: string
}

interface MutationRow {
  id: string
  direction: 'DEBIT' | 'KREDIT'
  amountRupiah: number
  referenceType: string
  description: string
  createdAt: string
}

export function LedgerPanel({ user }: { user: PublicUser }) {
  const [accounts, setAccounts] = useState<LedgerAccountRow[]>([])
  const [journals, setJournals] = useState<JournalRow[]>([])
  const [reversals, setReversals] = useState<ReversalRequestRow[]>([])
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null)
  const [mutations, setMutations] = useState<MutationRow[]>([])
  const [reversalReasons, setReversalReasons] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const canRequestReversal = user.role === 'ADMIN_KEUANGAN' || user.role === 'STAF_KEUANGAN'
  const canApproveReversal = user.role === 'ADMIN_KEUANGAN' || user.role === 'PIMPINAN'

  async function load() {
    try {
      const [accRes, jrnRes] = await Promise.all([
        apiFetch<{ accounts: LedgerAccountRow[] }>('/api/ledger/accounts'),
        apiFetch<{ journals: JournalRow[]; reversalRequests: ReversalRequestRow[] }>(
          '/api/ledger/journals',
        ),
      ])
      setAccounts(accRes.accounts)
      setJournals(jrnRes.journals)
      setReversals(jrnRes.reversalRequests)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat ledger')
    }
  }

  useEffect(() => {
    void load()
  }, [user.id])

  async function loadMutations(accountId: string) {
    setSelectedAccountId(accountId)
    try {
      const res = await apiFetch<{ mutations: MutationRow[] }>(
        `/api/ledger/accounts/${accountId}/mutations`,
      )
      setMutations(res.mutations)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat mutasi akun')
    }
  }

  async function handleRequestReversal(journalId: string) {
    setMsg(null)
    setErr(null)
    const reason = reversalReasons[journalId]?.trim()
    if (!reason || reason.length < 5) {
      setErr('Isi alasan pembalikan minimal 5 karakter.')
      return
    }
    try {
      await apiFetch('/api/ledger/reversals', {
        method: 'POST',
        body: JSON.stringify({ journalId, reason }),
      })
      setMsg('Pengajuan jurnal pembalik dibuat. Menunggu persetujuan orang kedua.')
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengajukan pembalikan')
    }
  }

  async function handleApproveReversal(reqId: string) {
    setMsg(null)
    setErr(null)
    try {
      await apiFetch(`/api/ledger/reversals/${reqId}/approve`, { method: 'POST' })
      setMsg('Jurnal pembalik disetujui dan diposting ke ledger.')
      await load()
      if (selectedAccountId) await loadMutations(selectedAccountId)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menyetujui pembalikan')
    }
  }

  async function handleRejectReversal(reqId: string) {
    setMsg(null)
    setErr(null)
    try {
      await apiFetch(`/api/ledger/reversals/${reqId}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Ditolak oleh penyetuju kedua' }),
      })
      setMsg('Pengajuan pembalikan ditolak.')
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menolak pembalikan')
    }
  }

  return (
    <div className="space-y-6">
      {msg && <div className="border border-black bg-neutral-100 p-3 text-sm">{msg}</div>}
      {err && <div className="border border-black bg-neutral-100 p-3 text-sm font-bold">{err}</div>}

      {/* Akun Ledger & Mutasi */}
      <div className="grid gap-6 md:grid-cols-2">
        <section className="border border-black p-4">
          <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
            Akun Ledger ({accounts.length}) — Klik untuk Mutasi
          </h3>
          <div className="mt-3 max-h-72 overflow-y-auto">
            <table className="w-full border-collapse border border-black text-xs">
              <thead>
                <tr className="border-b border-black bg-neutral-100">
                  <th className="border-r border-black p-2 text-left">Jenis</th>
                  <th className="border-r border-black p-2 text-left">Label Akun</th>
                  <th className="p-2 text-right">Saldo</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((a) => (
                  <tr
                    key={a.id}
                    onClick={() => loadMutations(a.id)}
                    className={`cursor-pointer border-b border-black ${
                      selectedAccountId === a.id ? 'bg-neutral-200 font-bold' : 'hover:bg-neutral-100'
                    }`}
                  >
                    <td className="border-r border-black p-2 font-mono">{a.type}</td>
                    <td className="border-r border-black p-2">{a.label}</td>
                    <td className="p-2 text-right font-mono">{formatRupiah(a.balanceRupiah)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="border border-black p-4">
          <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
            Mutasi Akun Terpilih
          </h3>
          {!selectedAccountId ? (
            <p className="mt-3 text-xs">Klik salah satu akun di sebelah kiri untuk melihat mutasinya.</p>
          ) : (
            <div className="mt-3 max-h-72 overflow-y-auto">
              <table className="w-full border-collapse border border-black text-xs">
                <thead>
                  <tr className="border-b border-black bg-neutral-100">
                    <th className="border-r border-black p-2 text-left">Waktu (WIB)</th>
                    <th className="border-r border-black p-2 text-left">Arah</th>
                    <th className="border-r border-black p-2 text-right">Nominal</th>
                    <th className="p-2 text-left">Keterangan</th>
                  </tr>
                </thead>
                <tbody>
                  {mutations.length === 0 && (
                    <tr>
                      <td colSpan={4} className="p-2 text-center">
                        Belum ada mutasi pada akun ini.
                      </td>
                    </tr>
                  )}
                  {mutations.map((m) => (
                    <tr key={m.id} className="border-b border-black">
                      <td className="border-r border-black p-2 font-mono">
                        {formatWib(m.createdAt)}
                      </td>
                      <td className="border-r border-black p-2 font-mono font-bold">
                        {m.direction}
                      </td>
                      <td className="border-r border-black p-2 text-right font-mono">
                        {formatRupiah(m.amountRupiah)}
                      </td>
                      <td className="p-2">{m.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Antrean Persetujuan Jurnal Pembalik */}
      {reversals.length > 0 && (
        <section className="border border-black p-4">
          <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
            Antrean Pengajuan Jurnal Pembalik (Persetujuan 2 Orang)
          </h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full border-collapse border border-black text-xs">
              <thead>
                <tr className="border-b border-black bg-neutral-100">
                  <th className="border-r border-black p-2 text-left">Jurnal Target</th>
                  <th className="border-r border-black p-2 text-left">Alasan Wajib</th>
                  <th className="border-r border-black p-2 text-left">Pengaju</th>
                  <th className="border-r border-black p-2 text-left">Status</th>
                  <th className="p-2 text-left">Persetujuan Kedua</th>
                </tr>
              </thead>
              <tbody>
                {reversals.map((r) => (
                  <tr key={r.id} className="border-b border-black">
                    <td className="border-r border-black p-2 font-mono">{r.journalId}</td>
                    <td className="border-r border-black p-2">{r.reason}</td>
                    <td className="border-r border-black p-2">{r.requestedByName}</td>
                    <td className="border-r border-black p-2 font-mono font-bold">{r.status}</td>
                    <td className="p-2">
                      {r.status === 'MENUNGGU' && canApproveReversal ? (
                        <div className="flex gap-1">
                          <button
                            type="button"
                            onClick={() => handleApproveReversal(r.id)}
                            className="border border-black bg-black px-2 py-1 text-[11px] font-bold text-white"
                          >
                            Setujui Pembalikan
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRejectReversal(r.id)}
                            className="border border-black px-2 py-1 text-[11px] font-bold"
                          >
                            Tolak
                          </button>
                        </div>
                      ) : (
                        <span className="font-mono text-[11px]">
                          {r.approvedByName ? `Oleh: ${r.approvedByName}` : '-'}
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

      {/* Riwayat Jurnal Double-Entry */}
      <section className="border border-black p-4">
        <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
          Jurnal Double-Entry Append-Only ({journals.length})
        </h3>
        <div className="mt-3 space-y-3">
          {journals.length === 0 && <p className="text-xs">Belum ada jurnal tercatat.</p>}
          {journals.map((j) => (
            <div key={j.id} className="border border-black p-3 text-xs">
              <div className="flex flex-wrap justify-between gap-2 border-b border-black pb-1.5">
                <div>
                  <span className="font-mono font-bold">{j.id}</span> ·{' '}
                  <span className="font-mono">[{j.referenceType}]</span> {j.description}
                  {j.reversalOfJournalId && (
                    <span className="ml-2 border border-black px-1 font-mono text-[10px]">
                      PEMBALIK {j.reversalOfJournalId}
                    </span>
                  )}
                </div>
                <span className="font-mono">{formatWib(j.createdAt)}</span>
              </div>
              <table className="mt-2 w-full border-collapse border border-black">
                <thead>
                  <tr className="border-b border-black bg-neutral-100">
                    <th className="border-r border-black p-1.5 text-left">Akun</th>
                    <th className="border-r border-black p-1.5 text-left">Arah</th>
                    <th className="p-1.5 text-right">Nominal</th>
                  </tr>
                </thead>
                <tbody>
                  {j.entries.map((e) => (
                    <tr key={e.id} className="border-b border-black">
                      <td className="border-r border-black p-1.5">{e.accountLabel}</td>
                      <td className="border-r border-black p-1.5 font-mono font-bold">
                        {e.direction}
                      </td>
                      <td className="p-1.5 text-right font-mono">{formatRupiah(e.amountRupiah)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {canRequestReversal && !j.reversalOfJournalId && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <input
                    type="text"
                    placeholder="Alasan pembalikan (min 5 karakter)"
                    value={reversalReasons[j.id] ?? ''}
                    onChange={(e) =>
                      setReversalReasons((prev) => ({ ...prev, [j.id]: e.target.value }))
                    }
                    className="flex-1 border border-black px-2 py-1 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => handleRequestReversal(j.id)}
                    className="border border-black px-3 py-1 text-xs font-bold hover:bg-neutral-100"
                  >
                    Ajukan Pembalikan
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
