import { useEffect, useState } from 'react'
import { ROLES, type Role } from '@pondok/shared'
import { apiFetch, type PublicUser, type TotpSetupInfo } from '../api.ts'

interface SchoolClassOption {
  id: string
  name: string
}

interface GuardianOption {
  id: string
  fullName: string
  whatsappNumber: string
}

export function UsersPanel({ user }: { user: PublicUser }) {
  const [users, setUsers] = useState<PublicUser[]>([])
  const [classes, setClasses] = useState<SchoolClassOption[]>([])
  const [guardians, setGuardians] = useState<GuardianOption[]>([])
  const [username, setUsername] = useState('')
  const [fullName, setFullName] = useState('')
  const [role, setRole] = useState<Role>('STAF_KEUANGAN')
  const [password, setPassword] = useState('')
  const [assignedClassIds, setAssignedClassIds] = useState<string[]>([])
  const [guardianId, setGuardianId] = useState('')
  const [createdTotp, setCreatedTotp] = useState<TotpSetupInfo | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const isAdmin = user.role === 'ADMIN_KEUANGAN'

  async function load() {
    try {
      const [uRes, cRes, gRes] = await Promise.all([
        apiFetch<{ users: PublicUser[] }>('/api/users'),
        apiFetch<{ classes: SchoolClassOption[] }>('/api/master/classes'),
        apiFetch<{ guardians: GuardianOption[] }>('/api/master/guardians').catch(() => ({
          guardians: [] as GuardianOption[],
        })),
      ])
      setUsers(uRes.users)
      setClasses(cRes.classes)
      setGuardians(gRes.guardians)
      if (!guardianId && gRes.guardians[0]) {
        setGuardianId(gRes.guardians[0].id)
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat pengguna')
    }
  }

  useEffect(() => {
    void load()
  }, [user.id])

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    setErr(null)
    setCreatedTotp(null)
    try {
      const res = await apiFetch<{ user: PublicUser; totpSetup: TotpSetupInfo | null }>(
        '/api/users',
        {
          method: 'POST',
          body: JSON.stringify({
            username,
            fullName,
            role,
            password,
            assignedClassIds: role === 'STAF_KEUANGAN' ? assignedClassIds : [],
            guardianId: role === 'WALI_SANTRI' ? guardianId || null : null,
          }),
        },
      )
      setUsername('')
      setFullName('')
      setPassword('')
      setAssignedClassIds([])
      setMsg(`Akun ${res.user.username} (${res.user.role}) berhasil dibuat.`)
      setCreatedTotp(res.totpSetup)
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menambah pengguna')
    }
  }

  async function handleToggleActive(target: PublicUser) {
    setMsg(null)
    setErr(null)
    try {
      await apiFetch(`/api/users/${target.id}/assignments`, {
        method: 'PATCH',
        body: JSON.stringify({
          assignedClassIds: target.assignedClassIds,
          isActive: !target.isActive,
        }),
      })
      setMsg(`Status akun ${target.username} diperbarui.`)
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengubah status akun')
    }
  }

  async function handleToggleStaffClass(target: PublicUser, classId: string) {
    setMsg(null)
    setErr(null)
    const exists = target.assignedClassIds.includes(classId)
    const next = exists
      ? target.assignedClassIds.filter((id) => id !== classId)
      : [...target.assignedClassIds, classId]
    try {
      await apiFetch(`/api/users/${target.id}/assignments`, {
        method: 'PATCH',
        body: JSON.stringify({ assignedClassIds: next }),
      })
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengubah penugasan kelas')
    }
  }

  return (
    <div className="space-y-6">
      {msg && <div className="border border-black bg-neutral-100 p-3 text-sm">{msg}</div>}
      {err && <div className="border border-black bg-neutral-100 p-3 text-sm font-bold">{err}</div>}

      {createdTotp && (
        <div className="border border-black bg-neutral-100 p-3 text-xs space-y-1">
          <p className="font-bold">Secret 2FA (TOTP) untuk Pengguna Baru:</p>
          <p className="font-mono break-all">{createdTotp.secret}</p>
          <p className="font-mono text-[11px] break-all">{createdTotp.otpauthUri}</p>
        </div>
      )}

      {isAdmin && (
        <section className="border border-black p-4">
          <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
            Tambah Pengguna & Peran RBAC
          </h3>
          <form onSubmit={handleCreateUser} className="mt-3 grid gap-3 md:grid-cols-2">
            <input
              type="text"
              required
              placeholder="Username (mis. staf.kasir1)"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="border border-black px-2 py-1.5 text-sm"
            />
            <input
              type="text"
              required
              placeholder="Nama Lengkap"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="border border-black px-2 py-1.5 text-sm"
            />
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as Role)}
              className="border border-black px-2 py-1.5 text-sm"
            >
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <input
              type="password"
              required
              minLength={8}
              placeholder="Password awal (min 8 karakter)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="border border-black px-2 py-1.5 text-sm"
            />
            {role === 'STAF_KEUANGAN' && classes.length > 0 && (
              <div className="md:col-span-2 border border-black p-2 text-xs">
                <p className="font-bold">Penugasan Kelas Staf Keuangan:</p>
                <div className="mt-1 flex flex-wrap gap-3">
                  {classes.map((c) => (
                    <label key={c.id} className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={assignedClassIds.includes(c.id)}
                        onChange={() =>
                          setAssignedClassIds((prev) =>
                            prev.includes(c.id)
                              ? prev.filter((id) => id !== c.id)
                              : [...prev, c.id],
                          )
                        }
                      />
                      {c.name}
                    </label>
                  ))}
                </div>
              </div>
            )}
            {role === 'WALI_SANTRI' && (
              <div className="md:col-span-2 border border-black p-2 text-xs space-y-1">
                <label className="block font-bold" htmlFor="guardian-select">
                  Tautkan ke Data Orang Tua / Wali Santri:
                </label>
                {guardians.length === 0 ? (
                  <p className="text-[11px]">
                    Belum ada data wali di Data Master. Tambahkan wali santri dulu sebelum membuat
                    akun Portal Orang Tua.
                  </p>
                ) : (
                  <select
                    id="guardian-select"
                    required
                    value={guardianId}
                    onChange={(e) => setGuardianId(e.target.value)}
                    className="w-full border border-black px-2 py-1.5 text-sm"
                  >
                    <option value="">-- Pilih Wali Santri --</option>
                    {guardians.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.fullName} ({g.whatsappNumber})
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}
            <div className="md:col-span-2">
              <button
                type="submit"
                className="border border-black bg-black px-4 py-1.5 text-xs font-bold text-white"
              >
                Buat Akun Pengguna
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="border border-black p-4">
        <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
          Daftar Pengguna & Ruang Lingkup ({users.length})
        </h3>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse border border-black text-xs">
            <thead>
              <tr className="border-b border-black bg-neutral-100">
                <th className="border-r border-black p-2 text-left">Username</th>
                <th className="border-r border-black p-2 text-left">Nama</th>
                <th className="border-r border-black p-2 text-left">Peran</th>
                <th className="border-r border-black p-2 text-left">2FA</th>
                <th className="border-r border-black p-2 text-left">Penugasan / Wali</th>
                <th className="p-2 text-left">Status</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className="border-b border-black">
                  <td className="border-r border-black p-2 font-mono">{u.username}</td>
                  <td className="border-r border-black p-2">{u.fullName}</td>
                  <td className="border-r border-black p-2 font-mono font-bold">{u.role}</td>
                  <td className="border-r border-black p-2 font-mono">
                    {u.requires2fa ? (u.totpEnabled ? 'AKTIF' : 'BELUM') : 'TIDAK WAJIB'}
                  </td>
                  <td className="border-r border-black p-2">
                    {u.role === 'STAF_KEUANGAN' && isAdmin ? (
                      <div className="flex flex-wrap gap-2">
                        {classes.map((c) => (
                          <label key={c.id} className="flex items-center gap-1">
                            <input
                              type="checkbox"
                              checked={u.assignedClassIds.includes(c.id)}
                              onChange={() => handleToggleStaffClass(u, c.id)}
                            />
                            {c.name}
                          </label>
                        ))}
                      </div>
                    ) : u.role === 'WALI_SANTRI' ? (
                      <span className="font-mono">
                        Wali:{' '}
                        {guardians.find((g) => g.id === u.guardianId)?.fullName ??
                          u.guardianId ??
                          '-'}
                      </span>
                    ) : (
                      <span className="font-mono">
                        {u.assignedClassIds.length > 0 ? u.assignedClassIds.join(', ') : '-'}
                      </span>
                    )}
                  </td>
                  <td className="p-2">
                    {isAdmin && u.id !== user.id ? (
                      <button
                        type="button"
                        onClick={() => handleToggleActive(u)}
                        className="border border-black px-2 py-0.5 font-mono text-[11px]"
                      >
                        {u.isActive ? 'AKTIF (Nonaktifkan)' : 'NONAKTIF (Aktifkan)'}
                      </button>
                    ) : (
                      <span className="font-mono">{u.isActive ? 'AKTIF' : 'NONAKTIF'}</span>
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
