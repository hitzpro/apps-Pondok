import { useEffect, useState } from 'react'
import { formatWib } from '@pondok/shared'
import { apiFetch, type PublicUser } from '../api.ts'

interface AuditLogRow {
  id: string
  actorUsername: string | null
  actorRole: string | null
  action: string
  targetType: string
  targetId: string
  terminal: string
  reason: string | null
  createdAt: string
}

export function AuditPanel({ user }: { user: PublicUser }) {
  const [logs, setLogs] = useState<AuditLogRow[]>([])
  const [err, setErr] = useState<string | null>(null)

  async function load() {
    try {
      const res = await apiFetch<{ logs: AuditLogRow[] }>('/api/audit-logs')
      setLogs(res.logs)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat audit log')
    }
  }

  useEffect(() => {
    void load()
  }, [user.id])

  return (
    <section className="border border-black p-4">
      <div className="flex items-center justify-between border-b border-black pb-2">
        <h3 className="text-sm font-bold uppercase">
          Audit Log Append-Only ({logs.length})
        </h3>
        <button
          type="button"
          onClick={load}
          className="border border-black px-2 py-1 text-xs font-bold hover:bg-neutral-100"
        >
          Muat Ulang
        </button>
      </div>

      {err && <div className="mt-3 border border-black p-2 text-xs font-bold">{err}</div>}

      <div className="mt-3 overflow-x-auto">
        <table className="w-full border-collapse border border-black text-xs">
          <thead>
            <tr className="border-b border-black bg-neutral-100">
              <th className="border-r border-black p-2 text-left">Waktu (WIB)</th>
              <th className="border-r border-black p-2 text-left">Aktor / Peran</th>
              <th className="border-r border-black p-2 text-left">Aksi</th>
              <th className="border-r border-black p-2 text-left">Objek</th>
              <th className="border-r border-black p-2 text-left">Terminal</th>
              <th className="p-2 text-left">Alasan / Keterangan</th>
            </tr>
          </thead>
          <tbody>
            {logs.length === 0 && (
              <tr>
                <td colSpan={6} className="p-3 text-center">
                  Belum ada catatan audit.
                </td>
              </tr>
            )}
            {logs.map((l) => (
              <tr key={l.id} className="border-b border-black">
                <td className="border-r border-black p-2 font-mono">{formatWib(l.createdAt)}</td>
                <td className="border-r border-black p-2 font-mono">
                  {l.actorUsername ?? '-'} ({l.actorRole ?? '-'})
                </td>
                <td className="border-r border-black p-2 font-mono font-bold">{l.action}</td>
                <td className="border-r border-black p-2 font-mono">
                  {l.targetType}:{l.targetId}
                </td>
                <td className="border-r border-black p-2 font-mono">{l.terminal}</td>
                <td className="p-2">{l.reason ?? '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
