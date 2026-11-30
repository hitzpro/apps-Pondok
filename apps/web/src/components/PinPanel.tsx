import { useEffect, useState } from 'react'
import {
  formatWib,
  type BiometricMethod,
  type PinRequestKind,
  type PinResetStatus,
} from '@pondok/shared'
import { apiFetch, type PublicUser } from '../api.ts'
import { isWebAuthnSupported, registerStudentPasskey } from '../biometric.ts'
import { isSafeStudentImageUrl } from '../photo.ts'

interface StudentPinRow {
  studentId: string
  nis: string
  fullName: string
  className: string
  absenNo: number
  photoUrl: string
  studentStatus: string
  pinStatus: 'BELUM_ADA' | 'AKTIF' | 'TERKUNCI' | 'MENUNGGU_AKTIVASI' | 'MENUNGGU_RESET'
  failedAttempts: number
  resetCount: number
  lastChangedAt: string | null
  pendingResetRequestId: string | null
}

interface PinResetRequestRow {
  id: string
  studentId: string
  kind: PinRequestKind
  hasStudentInputPin: boolean
  studentName: string
  studentNis: string
  studentPhotoUrl: string
  className: string
  reason: string
  status: PinResetStatus
  requestedByUserId: string
  requestedByName: string
  confirmedByName: string | null
  rejectionReason: string | null
  notifiedAckByRequester: boolean
  createdAt: string
  decidedAt: string | null
}

interface StudentBiometricRow {
  id: string
  studentId: string
  studentName: string
  studentNis: string
  className: string
  method: BiometricMethod
  label: string
  credentialId: string
  failedAttempts: number
  isLocked: boolean
  status: 'AKTIF' | 'NONAKTIF'
  enrolledByName: string
  confirmedByName: string
  lastUsedAt: string | null
  createdAt: string
}

interface BiometricEnrollReqRow {
  id: string
  studentId: string
  studentName: string
  studentNis: string
  studentPhotoUrl: string
  className: string
  method: BiometricMethod
  label: string
  credentialId: string
  note: string | null
  status: PinResetStatus
  requestedByUserId: string
  requestedByName: string
  confirmedByName: string | null
  rejectionReason: string | null
  createdAt: string
}

const PIN_ROWS_PER_PAGE = 10

export function PinPanel({ user }: { user: PublicUser }) {
  const [students, setStudents] = useState<StudentPinRow[]>([])
  const [requests, setRequests] = useState<PinResetRequestRow[]>([])
  const [notifications, setNotifications] = useState<PinResetRequestRow[]>([])
  const [unreadCount, setUnreadCount] = useState(0)

  const [oneTimePinBanner, setOneTimePinBanner] = useState<{
    studentName: string
    studentNis: string
    pin: string
    label: string
  } | null>(null)

  // Modal/Layar serahkan HP Ustadz ke Santri untuk input PIN 4 digit mandiri
  const [activeInputStudent, setActiveInputStudent] = useState<StudentPinRow | null>(null)
  const [inputStep, setInputStep] = useState<'FIRST' | 'CONFIRM'>('FIRST')
  const [pinFirst, setPinFirst] = useState('')
  const [pinConfirm, setPinConfirm] = useState('')
  const [activationNote, setActivationNote] = useState('')
  const [submittingPin, setSubmittingPin] = useState(false)

  // Pencarian, paginasi, & catatan tolakan
  const [searchTerm, setSearchTerm] = useState('')
  const [statusFilter, setStatusFilter] = useState<string>('')
  const [page, setPage] = useState(1)
  const [showActiveList, setShowActiveList] = useState(true)
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({})

  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  // Biometrik & Kartu NFC Santri
  const [bioCreds, setBioCreds] = useState<StudentBiometricRow[]>([])
  const [bioRequests, setBioRequests] = useState<BiometricEnrollReqRow[]>([])
  const [bioStudent, setBioStudent] = useState<StudentPinRow | null>(null)
  const [bioMethod, setBioMethod] = useState<BiometricMethod>('RFID_NFC')
  const [bioLabel, setBioLabel] = useState('Kartu Santri / Sidik Jari')
  const [bioTokenInput, setBioTokenInput] = useState('')
  const [bioNote, setBioNote] = useState('')
  const [submittingBio, setSubmittingBio] = useState(false)

  const canIssueInitialLoket = user.role === 'ADMIN_KEUANGAN' || user.role === 'STAF_KEUANGAN'
  const canSubmitByStudentViaUstadz = user.role === 'WALI_KELAS' || user.role === 'ADMIN_KEUANGAN'
  const canConfirmRequest = user.role === 'STAF_KEUANGAN' || user.role === 'ADMIN_KEUANGAN'

  async function load() {
    try {
      const [data, bioData] = await Promise.all([
        apiFetch<{
          students: StudentPinRow[]
          resetRequests: PinResetRequestRow[]
          notifications: PinResetRequestRow[]
          unreadCount: number
        }>('/api/pins'),
        apiFetch<{
          credentials: StudentBiometricRow[]
          enrollRequests: BiometricEnrollReqRow[]
        }>('/api/biometrics').catch(() => ({ credentials: [], enrollRequests: [] })),
      ])
      setStudents(data.students)
      setRequests(data.resetRequests)
      setNotifications(data.notifications ?? [])
      setUnreadCount(data.unreadCount ?? 0)
      setBioCreds(bioData.credentials)
      setBioRequests(bioData.enrollRequests)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat data PIN & biometrik santri')
    }
  }

  useEffect(() => {
    void load()
  }, [user.id])

  function openStudentPinEntry(stu: StudentPinRow) {
    setActiveInputStudent(stu)
    setInputStep('FIRST')
    setPinFirst('')
    setPinConfirm('')
    setActivationNote('')
    setErr(null)
    setMsg(null)
  }

  function handleKeypadDigit(digit: string) {
    if (inputStep === 'FIRST') {
      if (pinFirst.length >= 4) return
      const next = pinFirst + digit
      setPinFirst(next)
      if (next.length === 4) {
        setInputStep('CONFIRM')
      }
    } else {
      if (pinConfirm.length >= 4) return
      setPinConfirm(pinConfirm + digit)
    }
  }

  function handleKeypadBackspace() {
    if (inputStep === 'CONFIRM') {
      if (pinConfirm.length > 0) {
        setPinConfirm(pinConfirm.slice(0, -1))
      } else {
        setInputStep('FIRST')
        setPinFirst(pinFirst.slice(0, -1))
      }
    } else {
      setPinFirst(pinFirst.slice(0, -1))
    }
  }

  async function handleSubmitStudentActivation(e: React.FormEvent) {
    e.preventDefault()
    if (!activeInputStudent) return
    setMsg(null)
    setErr(null)
    if (pinFirst.length !== 4 || pinConfirm.length !== 4) {
      setErr('Santri harus memasukkan 4 digit PIN dan mengulanginya 4 digit lagi.')
      return
    }
    if (pinFirst !== pinConfirm) {
      setErr('PIN pertama dan konfirmasi PIN tidak cocok. Silakan ulangi.')
      setPinConfirm('')
      return
    }
    setSubmittingPin(true)
    try {
      await apiFetch('/api/pins/activation-requests', {
        method: 'POST',
        body: JSON.stringify({
          studentId: activeInputStudent.studentId,
          pin: pinFirst,
          confirmPin: pinConfirm,
          reason: activationNote.trim() || undefined,
        }),
      })
      setMsg(
        `Pengajuan PIN untuk ${activeInputStudent.fullName} terkirim ke Admin / Staf Keuangan. Setelah dikonfirmasi Keuangan, tabungan santri aktif untuk transaksi.`,
      )
      setActiveInputStudent(null)
      setPinFirst('')
      setPinConfirm('')
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengirim pengajuan PIN')
    } finally {
      setSubmittingPin(false)
    }
  }

  async function handleAckNotifications() {
    setErr(null)
    try {
      await apiFetch('/api/pins/notifications/ack', { method: 'POST', body: JSON.stringify({}) })
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menandai notifikasi')
    }
  }

  async function handleIssuePinLoket(s: StudentPinRow) {
    setMsg(null)
    setErr(null)
    try {
      const res = await apiFetch<{
        studentName: string
        studentNis: string
        oneTimePlaintextPin: string
      }>('/api/pins/issue', {
        method: 'POST',
        body: JSON.stringify({ studentId: s.studentId }),
      })
      setOneTimePinBanner({
        studentName: res.studentName,
        studentNis: res.studentNis,
        pin: res.oneTimePlaintextPin,
        label: 'PIN Awal Santri (Terbit di Loket Keuangan — Sekali Saja)',
      })
      setMsg(`PIN awal berhasil dibuat untuk ${res.studentName}.`)
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menerbitkan PIN')
    }
  }

  async function handleConfirmRequest(reqRow: PinResetRequestRow) {
    setMsg(null)
    setErr(null)
    try {
      const res = await apiFetch<{
        studentName: string
        studentNis: string
        oneTimePlaintextPin: string | null
        activatedFromStudentInput: boolean
      }>(`/api/pins/reset-requests/${reqRow.id}/confirm`, {
        method: 'POST',
        body: JSON.stringify({}),
      })

      if (res.activatedFromStudentInput || !res.oneTimePlaintextPin) {
        setMsg(
          `PIN & tabungan transaksi untuk ${res.studentName} (${res.studentNis}) telah AKTIF sesuai input mandiri santri. Notifikasi otomatis dikirim ke daftar Ustadz.`,
        )
      } else {
        setOneTimePinBanner({
          studentName: res.studentName,
          studentNis: res.studentNis,
          pin: res.oneTimePlaintextPin,
          label: 'PIN Baru Hasil Reset (Ditampilkan Sekali Saja)',
        })
        setMsg(`Reset PIN untuk ${res.studentName} selesai dikonfirmasi.`)
      }
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengonfirmasi pengajuan PIN')
    }
  }

  async function handleRejectRequest(reqRow: PinResetRequestRow) {
    setMsg(null)
    setErr(null)
    const reason = (rejectReasons[reqRow.id] ?? '').trim() || 'Ditolak saat verifikasi keuangan'
    try {
      await apiFetch(`/api/pins/reset-requests/${reqRow.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      })
      setMsg(`Pengajuan PIN untuk ${reqRow.studentName} ditolak.`)
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menolak pengajuan PIN')
    }
  }

  async function handleEnrollBiometric(e: React.FormEvent) {
    e.preventDefault()
    if (!bioStudent) return
    setMsg(null)
    setErr(null)
    setSubmittingBio(true)
    try {
      if (bioMethod === 'WEBAUTHN_PASSKEY') {
        const reg = await registerStudentPasskey({
          studentId: bioStudent.studentId,
          studentName: bioStudent.fullName,
          nis: bioStudent.nis,
        })
        await apiFetch('/api/biometrics/enroll-requests', {
          method: 'POST',
          body: JSON.stringify({
            studentId: bioStudent.studentId,
            method: 'WEBAUTHN_PASSKEY',
            label: bioLabel.trim() || 'Passkey Sidik Jari/Wajah',
            credentialId: reg.credentialId,
            publicKeySpkiBase64: reg.publicKeySpkiBase64,
            note: bioNote.trim() || undefined,
          }),
        })
      } else {
        const token = bioTokenInput.trim()
        if (token.length < 4) {
          throw new Error('Tempelkan kartu NFC atau isi ID scanner minimal 4 karakter.')
        }
        const credId = `${bioMethod.toLowerCase()}_${bioStudent.nis}_${Date.now()}`
        await apiFetch('/api/biometrics/enroll-requests', {
          method: 'POST',
          body: JSON.stringify({
            studentId: bioStudent.studentId,
            method: bioMethod,
            label: bioLabel.trim() || bioMethod,
            credentialId: credId,
            tokenSecret: token,
            note: bioNote.trim() || undefined,
          }),
        })
      }
      setMsg(
        `Pengajuan biometrik (${bioMethod}) untuk ${bioStudent.fullName} terkirim ke antrean verifikasi Staf Keuangan.`,
      )
      setBioStudent(null)
      setBioTokenInput('')
      setBioNote('')
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mendaftarkan biometrik')
    } finally {
      setSubmittingBio(false)
    }
  }

  async function handleConfirmBioRequest(id: string) {
    setMsg(null)
    setErr(null)
    try {
      await apiFetch(`/api/biometrics/enroll-requests/${id}/confirm`, {
        method: 'POST',
        body: JSON.stringify({}),
      })
      setMsg('Biometrik santri aktif dikonfirmasi dan siap dipakai di kasir UMKM / Layar Santri.')
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengonfirmasi biometrik')
    }
  }

  async function handleRejectBioRequest(id: string) {
    setMsg(null)
    setErr(null)
    try {
      await apiFetch(`/api/biometrics/enroll-requests/${id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Ditolak saat verifikasi biometrik keuangan' }),
      })
      setMsg('Pengajuan biometrik ditolak.')
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menolak pengajuan biometrik')
    }
  }

  async function handleRevokeBiometric(id: string) {
    setMsg(null)
    setErr(null)
    try {
      await apiFetch(`/api/biometrics/${id}/revoke`, { method: 'POST', body: JSON.stringify({}) })
      setMsg('Biometrik / kartu NFC santri dinonaktifkan.')
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menonaktifkan biometrik')
    }
  }

  const activeStudents = students.filter((s) => s.pinStatus === 'AKTIF' && s.studentStatus === 'AKTIF')
  const pendingQueue = requests.filter((r) => r.status === 'MENUNGGU')

  const qLower = searchTerm.trim().toLowerCase()
  const filteredStudents = students.filter((s) => {
    if (statusFilter && s.pinStatus !== statusFilter) return false
    if (!qLower) return true
    return (
      s.fullName.toLowerCase().includes(qLower) ||
      s.nis.toLowerCase().includes(qLower) ||
      s.className.toLowerCase().includes(qLower)
    )
  })
  const totalPages = Math.max(1, Math.ceil(filteredStudents.length / PIN_ROWS_PER_PAGE))
  const safePage = Math.min(page, totalPages)
  const pageStart = (safePage - 1) * PIN_ROWS_PER_PAGE
  const paginatedStudents = filteredStudents.slice(pageStart, pageStart + PIN_ROWS_PER_PAGE)

  return (
    <div className="space-y-6">
      {msg && <div className="border border-black bg-neutral-100 p-3 text-sm">{msg}</div>}
      {err && <div className="border border-black bg-neutral-100 p-3 text-sm font-bold">{err}</div>}

      {/* Layar Khusus: Serahkan HP Ustadz ke Santri untuk Input PIN 4-Digit Sendiri */}
      {activeInputStudent && (
        <section className="border-4 border-black bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-black pb-2">
            <div>
              <span className="border border-black bg-black px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                SERAHKAN HP KE SANTRI
              </span>
              <h3 className="mt-1 text-base font-bold uppercase">
                Santri Memasukkan PIN Rahasia (4 Digit)
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setActiveInputStudent(null)}
              className="border border-black px-3 py-1 text-xs font-bold hover:bg-neutral-200"
            >
              Batal
            </button>
          </div>

          <div className="flex items-center gap-3 border border-black bg-neutral-100 p-3">
            {isSafeStudentImageUrl(activeInputStudent.photoUrl) ? (
              <img
                src={activeInputStudent.photoUrl}
                alt={activeInputStudent.fullName}
                className="h-14 w-14 border border-black object-cover"
              />
            ) : (
              <div className="flex h-14 w-14 shrink-0 items-center justify-center border border-dashed border-black bg-white text-[10px] text-center">
                Belum ada foto
              </div>
            )}
            <div className="text-xs space-y-0.5">
              <div className="text-sm font-bold">{activeInputStudent.fullName}</div>
              <div className="font-mono">
                {activeInputStudent.className} · NIS {activeInputStudent.nis} · Absen #
                {activeInputStudent.absenNo}
              </div>
              <div>
                Pastikan santri ini benar-benar berdiri di hadapan Ustadz sebelum memasukkan PIN.
              </div>
            </div>
          </div>

          <form onSubmit={handleSubmitStudentActivation} className="grid gap-4 md:grid-cols-2">
            <div className="space-y-3">
              <div>
                <div className="text-xs font-bold uppercase">
                  1. Masukkan PIN Pilihan Santri (4 Digit)
                </div>
                <div className="mt-1 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setInputStep('FIRST')}
                    className={`flex-1 border-2 border-black px-3 py-2 font-mono text-2xl tracking-[0.5em] text-center ${
                      inputStep === 'FIRST' ? 'bg-neutral-100 font-bold' : 'bg-white'
                    }`}
                  >
                    {pinFirst.replace(/./g, '●').padEnd(4, '_')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPinFirst('')
                      setPinConfirm('')
                      setInputStep('FIRST')
                    }}
                    className="border border-black px-2 py-2 text-xs"
                  >
                    Ulang
                  </button>
                </div>
              </div>

              <div>
                <div className="text-xs font-bold uppercase">
                  2. Ulangi Ketik PIN yang Sama (Konfirmasi)
                </div>
                <button
                  type="button"
                  onClick={() => setInputStep('CONFIRM')}
                  className={`mt-1 w-full border-2 border-black px-3 py-2 font-mono text-2xl tracking-[0.5em] text-center ${
                    inputStep === 'CONFIRM' ? 'bg-neutral-100 font-bold' : 'bg-white'
                  }`}
                >
                  {pinConfirm.replace(/./g, '●').padEnd(4, '_')}
                </button>
              </div>

              <div className="border border-black bg-neutral-100 p-2 text-[11px]">
                <strong>Aturan PIN aman:</strong> Jangan gunakan angka urut (<code>1234</code>),
                angka kembar/berulang (<code>0000</code>, <code>1122</code>, <code>1212</code>), atau
                4 digit terakhir NIS santri.
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase">
                  Catatan Ustadz (Opsional)
                </label>
                <input
                  type="text"
                  placeholder="Misal: Aktivasi PIN perdana di kelas 7A"
                  value={activationNote}
                  onChange={(e) => setActivationNote(e.target.value)}
                  className="mt-1 w-full border border-black px-2 py-1 text-xs"
                />
              </div>

              <button
                type="submit"
                disabled={submittingPin || pinFirst.length !== 4 || pinConfirm.length !== 4}
                className="w-full border border-black bg-black px-4 py-2.5 text-xs font-bold text-white disabled:opacity-50"
              >
                {submittingPin
                  ? 'Mengirim Pengajuan...'
                  : 'Kirim Pengajuan Aktivasi ke Keuangan'}
              </button>
            </div>

            {/* Keypad Angka Besar Ramah HP Ustadz */}
            <div className="border border-black p-3 bg-neutral-100">
              <div className="mb-2 text-center text-xs font-bold uppercase">
                Keypad Input Santri (
                {inputStep === 'FIRST' ? 'Langkah 1: PIN Baru' : 'Langkah 2: Ulangi PIN'})
              </div>
              <div className="grid grid-cols-3 gap-2">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => handleKeypadDigit(d)}
                    className="border-2 border-black bg-white py-3 font-mono text-xl font-bold hover:bg-neutral-200 active:bg-black active:text-white"
                  >
                    {d}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    if (inputStep === 'FIRST') setPinFirst('')
                    else setPinConfirm('')
                  }}
                  className="border-2 border-black bg-white py-3 text-xs font-bold hover:bg-neutral-200"
                >
                  HAPUS
                </button>
                <button
                  type="button"
                  onClick={() => handleKeypadDigit('0')}
                  className="border-2 border-black bg-white py-3 font-mono text-xl font-bold hover:bg-neutral-200 active:bg-black active:text-white"
                >
                  0
                </button>
                <button
                  type="button"
                  onClick={handleKeypadBackspace}
                  className="border-2 border-black bg-white py-3 text-xs font-bold hover:bg-neutral-200"
                >
                  ← Koreksi
                </button>
              </div>
            </div>
          </form>
        </section>
      )}

      {oneTimePinBanner && (
        <section className="border-2 border-black bg-neutral-100 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-bold uppercase">{oneTimePinBanner.label}</p>
              <p className="mt-1 text-sm">
                Santri: <strong>{oneTimePinBanner.studentName}</strong> ({oneTimePinBanner.studentNis})
              </p>
              <p className="mt-2 border-2 border-black bg-white px-4 py-2 font-mono text-2xl font-bold tracking-widest inline-block">
                {oneTimePinBanner.pin}
              </p>
              <p className="mt-2 text-xs">
                Catat atau sampaikan langsung ke santri yang bersangkutan. Setelah kotak ini ditutup,
                PIN tidak dapat dilihat lagi oleh siapapun.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOneTimePinBanner(null)}
              className="border border-black bg-black px-3 py-1.5 text-xs font-bold text-white"
            >
              Sudah Dicatat (Tutup)
            </button>
          </div>
        </section>
      )}

      {/* Notifikasi & Daftar Santri Aktif Siap Transaksi untuk Ustadz */}
      <section className="border-2 border-black p-4 space-y-3 bg-neutral-100">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black pb-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold uppercase">
              Notifikasi & Daftar Santri Aktif Transaksi ({activeStudents.length} Aktif)
            </h3>
            {unreadCount > 0 && (
              <span className="border border-black bg-black px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                {unreadCount} KONFIRMASI BARU
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {unreadCount > 0 && canSubmitByStudentViaUstadz && (
              <button
                type="button"
                onClick={handleAckNotifications}
                className="border border-black bg-white px-2.5 py-1 text-xs font-bold hover:bg-neutral-200"
              >
                Tandai Sudah Dibaca
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowActiveList((v) => !v)}
              className="border border-black bg-white px-2.5 py-1 text-xs font-bold hover:bg-neutral-200"
            >
              {showActiveList ? 'Sembunyikan Daftar Aktif' : 'Lihat Daftar Aktif'}
            </button>
            <button
              type="button"
              onClick={() => void load()}
              className="border border-black bg-black px-2.5 py-1 text-xs font-bold text-white"
            >
              Segarkan Notifikasi
            </button>
          </div>
        </div>

        {/* Notifikasi Hasil Konfirmasi Terbaru dari Staf Keuangan */}
        {notifications.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-xs font-bold uppercase">
              Update Terbaru dari Admin / Staf Keuangan:
            </div>
            <div className="max-h-44 overflow-y-auto space-y-1">
              {notifications.slice(0, 8).map((n) => (
                <div
                  key={n.id}
                  className={`flex flex-wrap items-center justify-between gap-2 border border-black p-2 text-xs ${
                    !n.notifiedAckByRequester && n.requestedByUserId === user.id
                      ? 'bg-white font-bold'
                      : 'bg-white'
                  }`}
                >
                  <div>
                    <span
                      className={`mr-2 border border-black px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                        n.status === 'DISETUJUI' ? 'bg-black text-white' : 'bg-white text-black'
                      }`}
                    >
                      {n.status === 'DISETUJUI' ? 'AKTIF / DISETUJUI' : 'DITOLAK'}
                    </span>
                    <strong>{n.studentName}</strong> ({n.className} · NIS {n.studentNis}) —{' '}
                    {n.status === 'DISETUJUI'
                      ? `PIN & tabungan sudah AKTIF untuk transaksi UMKM (dikonfirmasi oleh ${n.confirmedByName ?? 'Keuangan'})`
                      : `Ditolak: ${n.rejectionReason ?? '-'}`}
                  </div>
                  <span className="font-mono text-[11px]">
                    {n.decidedAt ? formatWib(n.decidedAt) : formatWib(n.createdAt)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* List Santri yang Sudah Aktif Bisa Transaksi */}
        {showActiveList && (
          <div>
            <div className="text-xs font-bold uppercase mb-1.5">
              Santri yang Sudah Aktif & Bisa Bertransaksi ({activeStudents.length} santri):
            </div>
            {activeStudents.length === 0 ? (
              <p className="border border-black bg-white p-2 text-xs">
                Belum ada santri dengan PIN aktif. Minta santri menginput PIN lewat HP Ustadz lalu
                tunggu konfirmasi Staf Keuangan.
              </p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-3">
                {activeStudents.map((stu) => (
                  <div
                    key={stu.studentId}
                    className="flex items-center gap-2 border border-black bg-white p-2 text-xs"
                  >
                    {isSafeStudentImageUrl(stu.photoUrl) ? (
                      <img
                        src={stu.photoUrl}
                        alt={stu.fullName}
                        className="h-9 w-9 shrink-0 border border-black object-cover"
                      />
                    ) : (
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center border border-dashed border-black text-[9px] text-center">
                        No Foto
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-bold">{stu.fullName}</div>
                      <div className="font-mono text-[10px]">
                        {stu.className} · NIS {stu.nis}
                      </div>
                    </div>
                    <span className="border border-black bg-black px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                      AKTIF
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Antrean Verifikasi untuk Admin / Staf Keuangan */}
      {pendingQueue.length > 0 && (
        <section className="border-2 border-black p-4 space-y-3">
          <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
            Antrean Konfirmasi Pengajuan PIN ({pendingQueue.length} Menunggu Keuangan)
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse border border-black text-xs">
              <thead>
                <tr className="border-b border-black bg-neutral-100">
                  <th className="border-r border-black p-2 text-left">Waktu</th>
                  <th className="border-r border-black p-2 text-left">Santri</th>
                  <th className="border-r border-black p-2 text-left">Jenis Pengajuan</th>
                  <th className="border-r border-black p-2 text-left">Ustadz / Pemohon</th>
                  <th className="p-2 text-left">Konfirmasi Keuangan</th>
                </tr>
              </thead>
              <tbody>
                {pendingQueue.map((r) => (
                  <tr key={r.id} className="border-b border-black">
                    <td className="border-r border-black p-2 font-mono">{formatWib(r.createdAt)}</td>
                    <td className="border-r border-black p-2">
                      <div className="flex items-center gap-2">
                        {isSafeStudentImageUrl(r.studentPhotoUrl) && (
                          <img
                            src={r.studentPhotoUrl}
                            alt={r.studentName}
                            className="h-9 w-9 border border-black object-cover"
                          />
                        )}
                        <div>
                          <strong>{r.studentName}</strong> ({r.studentNis})
                          <div className="text-[11px]">{r.className}</div>
                        </div>
                      </div>
                    </td>
                    <td className="border-r border-black p-2">
                      <span className="border border-black px-1.5 py-0.5 font-mono text-[10px] font-bold">
                        {r.kind === 'AKTIVASI_SANTRI' ? 'AKTIVASI PIN BARU' : 'RESET / GANTI PIN'}
                      </span>
                      <div className="mt-1 text-[11px]">{r.reason}</div>
                      {r.hasStudentInputPin && (
                        <div className="font-mono text-[10px]">
                          PIN 4-digit sudah diinput santri (terenkripsi)
                        </div>
                      )}
                    </td>
                    <td className="border-r border-black p-2">{r.requestedByName}</td>
                    <td className="p-2">
                      {canConfirmRequest ? (
                        r.requestedByUserId === user.id ? (
                          <span className="font-mono text-[11px]">
                            Menunggu staf/admin lain (aturan 2 orang)
                          </span>
                        ) : (
                          <div className="space-y-1.5">
                            <div className="flex flex-wrap gap-1">
                              <button
                                type="button"
                                onClick={() => handleConfirmRequest(r)}
                                className="border border-black bg-black px-2.5 py-1 text-[11px] font-bold text-white"
                              >
                                Konfirmasi & Aktifkan PIN
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRejectRequest(r)}
                                className="border border-black px-2 py-1 text-[11px] font-bold hover:bg-neutral-200"
                              >
                                Tolak
                              </button>
                            </div>
                            <input
                              type="text"
                              placeholder="Alasan jika ditolak..."
                              value={rejectReasons[r.id] ?? ''}
                              onChange={(e) =>
                                setRejectReasons((prev) => ({
                                  ...prev,
                                  [r.id]: e.target.value,
                                }))
                              }
                              className="w-full border border-black px-2 py-0.5 text-[11px]"
                            />
                          </div>
                        )
                      ) : (
                        <span className="font-mono text-[11px]">Menunggu verifikasi Keuangan</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Daftar Seluruh Santri untuk Input PIN & Pemantauan */}
      <section className="border border-black p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black pb-2">
          <h3 className="text-sm font-bold uppercase">
            Kelola PIN 4-Digit Santri ({filteredStudents.length}
            {filteredStudents.length !== students.length ? ` dari ${students.length}` : ''})
          </h3>
          <div className="flex flex-wrap gap-2">
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value)
                setPage(1)
              }}
              className="border border-black bg-white px-2 py-1 text-xs"
            >
              <option value="">Semua Status PIN</option>
              <option value="BELUM_ADA">BELUM_ADA</option>
              <option value="MENUNGGU_AKTIVASI">MENUNGGU_AKTIVASI</option>
              <option value="MENUNGGU_RESET">MENUNGGU_RESET</option>
              <option value="AKTIF">AKTIF</option>
              <option value="TERKUNCI">TERKUNCI</option>
            </select>
            <input
              type="text"
              placeholder="Cari nama / NIS / kelas..."
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value)
                setPage(1)
              }}
              className="w-48 border border-black px-2 py-1 text-xs"
            />
          </div>
        </div>

        <p className="text-xs">
          <strong>Alur Aktivasi di Kelas:</strong> Ustadz memanggil santri satu per satu → klik{' '}
          <strong>Input PIN oleh Santri</strong> dan serahkan HP ke santri untuk mengetik 4 digit
          PIN rahasianya → pengajuan masuk ke Admin/Staf Keuangan untuk dikonfirmasi → santri
          otomatis masuk daftar <strong>Aktif Transaksi</strong>.
        </p>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse border border-black text-xs">
            <thead>
              <tr className="border-b border-black bg-neutral-100">
                <th className="border-r border-black p-2 text-left">Santri</th>
                <th className="border-r border-black p-2 text-left">Kelas / Absen</th>
                <th className="border-r border-black p-2 text-left">Status PIN</th>
                <th className="border-r border-black p-2 text-center">Salah / Reset</th>
                <th className="p-2 text-left">Tindakan</th>
              </tr>
            </thead>
            <tbody>
              {paginatedStudents.length === 0 && (
                <tr>
                  <td colSpan={5} className="p-3 text-center">
                    Belum ada data santri yang cocok.
                  </td>
                </tr>
              )}
              {paginatedStudents.map((s) => (
                <tr key={s.studentId} className="border-b border-black">
                  <td className="border-r border-black p-2">
                    <div className="flex items-center gap-2">
                      {isSafeStudentImageUrl(s.photoUrl) ? (
                        <img
                          src={s.photoUrl}
                          alt={s.fullName}
                          className="h-9 w-9 shrink-0 border border-black object-cover"
                        />
                      ) : (
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center border border-dashed border-black text-[9px] text-center">
                          No Foto
                        </div>
                      )}
                      <div>
                        <strong>{s.fullName}</strong>
                        <div className="font-mono text-[11px]">NIS: {s.nis}</div>
                      </div>
                    </div>
                  </td>
                  <td className="border-r border-black p-2">
                    {s.className} (#{s.absenNo})
                  </td>
                  <td className="border-r border-black p-2 font-mono font-bold">
                    {s.pinStatus}
                    {s.lastChangedAt && (
                      <div className="font-normal text-[11px]">{formatWib(s.lastChangedAt)}</div>
                    )}
                  </td>
                  <td className="border-r border-black p-2 text-center font-mono">
                    {s.failedAttempts}/3 · Reset {s.resetCount}x
                  </td>
                  <td className="p-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {canSubmitByStudentViaUstadz &&
                        s.studentStatus === 'AKTIF' &&
                        s.pinStatus !== 'MENUNGGU_AKTIVASI' &&
                        s.pinStatus !== 'MENUNGGU_RESET' && (
                          <button
                            type="button"
                            onClick={() => openStudentPinEntry(s)}
                            className="border border-black bg-black px-2.5 py-1 text-[11px] font-bold text-white hover:bg-neutral-800"
                          >
                            {s.pinStatus === 'BELUM_ADA'
                              ? 'Input PIN oleh Santri'
                              : 'Ajukan PIN Baru oleh Santri'}
                          </button>
                        )}
                      {canSubmitByStudentViaUstadz && s.studentStatus === 'AKTIF' && (
                        <button
                          type="button"
                          onClick={() => {
                            setBioStudent(s)
                            setBioMethod(isWebAuthnSupported() ? 'WEBAUTHN_PASSKEY' : 'RFID_NFC')
                            setBioLabel(isWebAuthnSupported() ? 'Sidik Jari / Passkey' : 'Kartu NFC Santri')
                            setBioTokenInput('')
                            setErr(null)
                          }}
                          className="border border-black bg-white px-2.5 py-1 text-[11px] font-bold hover:bg-neutral-200"
                        >
                          + Biometrik / NFC
                        </button>
                      )}
                      {canIssueInitialLoket &&
                        s.pinStatus === 'BELUM_ADA' &&
                        s.studentStatus === 'AKTIF' && (
                          <button
                            type="button"
                            onClick={() => handleIssuePinLoket(s)}
                            className="border border-black bg-white px-2.5 py-1 text-[11px] font-bold hover:bg-neutral-200"
                          >
                            Terbitkan PIN Acak (Loket)
                          </button>
                        )}
                      {(s.pinStatus === 'MENUNGGU_AKTIVASI' || s.pinStatus === 'MENUNGGU_RESET') && (
                        <span className="font-mono text-[11px]">
                          Menunggu konfirmasi Staf Keuangan...
                        </span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Paginasi (>10 data) */}
        {filteredStudents.length > PIN_ROWS_PER_PAGE && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
            <span className="font-mono">
              Menampilkan {pageStart + 1}–
              {Math.min(pageStart + PIN_ROWS_PER_PAGE, filteredStudents.length)} dari{' '}
              {filteredStudents.length} santri (Halaman {safePage} / {totalPages})
            </span>
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="border border-black px-2.5 py-1 font-bold disabled:opacity-40"
              >
                Sebelumnya
              </button>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="border border-black px-2.5 py-1 font-bold disabled:opacity-40"
              >
                Berikutnya
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Riwayat Seluruh Pengajuan & Reset */}
      <section className="border border-black p-4">
        <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
          Riwayat Pengajuan & Aktivasi PIN ({requests.length})
        </h3>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse border border-black text-xs">
            <thead>
              <tr className="border-b border-black bg-neutral-100">
                <th className="border-r border-black p-2 text-left">Waktu</th>
                <th className="border-r border-black p-2 text-left">Santri</th>
                <th className="border-r border-black p-2 text-left">Jenis & Catatan</th>
                <th className="border-r border-black p-2 text-left">Pemohon (Ustadz)</th>
                <th className="border-r border-black p-2 text-left">Status</th>
                <th className="p-2 text-left">Dikonfirmasi Oleh</th>
              </tr>
            </thead>
            <tbody>
              {requests.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-3 text-center">
                    Belum ada riwayat pengajuan PIN.
                  </td>
                </tr>
              )}
              {requests.map((r) => (
                <tr key={r.id} className="border-b border-black">
                  <td className="border-r border-black p-2 font-mono">{formatWib(r.createdAt)}</td>
                  <td className="border-r border-black p-2">
                    <strong>{r.studentName}</strong> ({r.studentNis})
                    <div className="text-[11px]">{r.className}</div>
                  </td>
                  <td className="border-r border-black p-2">
                    <span className="font-mono text-[10px] font-bold">[{r.kind}]</span> {r.reason}
                  </td>
                  <td className="border-r border-black p-2">{r.requestedByName}</td>
                  <td className="border-r border-black p-2 font-mono font-bold">
                    {r.status}
                    {r.rejectionReason && (
                      <div className="font-normal text-[11px]">{r.rejectionReason}</div>
                    )}
                  </td>
                  <td className="p-2 font-mono text-[11px]">{r.confirmedByName ?? '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Form Pendaftaran Biometrik / Kartu NFC (Langkah 1 Ustadz/Admin) */}
      {bioStudent && (
        <section className="border-4 border-black bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-black pb-2">
            <div>
              <span className="border border-black bg-black px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                PENDAFTARAN BIOMETRIK / KARTU NFC
              </span>
              <h3 className="mt-1 text-base font-bold uppercase">
                {bioStudent.fullName} ({bioStudent.className} · NIS {bioStudent.nis})
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setBioStudent(null)}
              className="border border-black px-3 py-1 text-xs font-bold hover:bg-neutral-200"
            >
              Tutup
            </button>
          </div>

          <form onSubmit={handleEnrollBiometric} className="grid gap-3 md:grid-cols-2 text-xs">
            <div>
              <label className="block font-bold uppercase">Metode Biometrik / Kartu</label>
              <select
                value={bioMethod}
                onChange={(e) => setBioMethod(e.target.value as BiometricMethod)}
                className="mt-1 w-full border border-black bg-white px-2 py-1.5 text-xs"
              >
                <option value="RFID_NFC">Kartu RFID / NFC Santri (Tap Scanner)</option>
                <option value="FINGERPRINT_USB">Scanner Sidik Jari USB (Meja Kasir)</option>
                <option value="WEBAUTHN_PASSKEY">
                  Passkey / Sidik Jari Perangkat (Windows Hello / TouchID / Android)
                </option>
              </select>
            </div>
            <div>
              <label className="block font-bold uppercase">Label Perangkat / Kartu</label>
              <input
                type="text"
                required
                value={bioLabel}
                onChange={(e) => setBioLabel(e.target.value)}
                placeholder="Misal: Kartu Santri #1 atau Jari Telunjuk Kanan"
                className="mt-1 w-full border border-black px-2 py-1.5 text-xs"
              />
            </div>

            {bioMethod !== 'WEBAUTHN_PASSKEY' ? (
              <div>
                <label className="block font-bold uppercase">
                  Scan / Ketik ID Kartu NFC atau Token Sidik Jari USB
                </label>
                <input
                  type="password"
                  required
                  value={bioTokenInput}
                  onChange={(e) => setBioTokenInput(e.target.value)}
                  placeholder="Tempelkan kartu atau scan jari di reader..."
                  className="mt-1 w-full border border-black px-2 py-1.5 font-mono text-xs"
                />
              </div>
            ) : (
              <div className="border border-black bg-neutral-100 p-2">
                {isWebAuthnSupported()
                  ? 'Siap mendaftarkan sensor sidik jari/wajah perangkat ini. Klik tombol di bawah lalu santri menempelkan jarinya.'
                  : 'Perangkat/browser ini tidak mendukung WebAuthn Passkey. Pilih Kartu RFID/NFC atau USB Scanner.'}
              </div>
            )}

            <div>
              <label className="block font-bold uppercase">Catatan (Opsional)</label>
              <input
                type="text"
                value={bioNote}
                onChange={(e) => setBioNote(e.target.value)}
                placeholder="Misal: Opsi cadangan jika santri lupa PIN"
                className="mt-1 w-full border border-black px-2 py-1.5 text-xs"
              />
            </div>

            <div className="md:col-span-2">
              <button
                type="submit"
                disabled={
                  submittingBio || (bioMethod === 'WEBAUTHN_PASSKEY' && !isWebAuthnSupported())
                }
                className="border border-black bg-black px-4 py-2 text-xs font-bold text-white disabled:opacity-40"
              >
                {submittingBio
                  ? 'Memproses...'
                  : 'Daftarkan Biometrik & Kirim ke Verifikasi Keuangan'}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Antrean & Daftar Biometrik / Kartu NFC Santri */}
      <section className="border border-black p-4 space-y-4">
        <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
          Opsi Biometrik & Kartu NFC Santri ({bioCreds.filter((b) => b.status === 'AKTIF').length}{' '}
          Aktif · {bioRequests.filter((r) => r.status === 'MENUNGGU').length} Menunggu)
        </h3>

        {bioRequests.some((r) => r.status === 'MENUNGGU') && (
          <div className="overflow-x-auto">
            <div className="mb-1 text-xs font-bold uppercase">
              Antrean Konfirmasi Biometrik (Wajib 2 Orang):
            </div>
            <table className="w-full border-collapse border border-black text-xs">
              <thead>
                <tr className="border-b border-black bg-neutral-100">
                  <th className="border-r border-black p-2 text-left">Santri</th>
                  <th className="border-r border-black p-2 text-left">Metode & Label</th>
                  <th className="border-r border-black p-2 text-left">Didaftarkan Oleh</th>
                  <th className="p-2 text-left">Konfirmasi Keuangan</th>
                </tr>
              </thead>
              <tbody>
                {bioRequests
                  .filter((r) => r.status === 'MENUNGGU')
                  .map((r) => (
                    <tr key={r.id} className="border-b border-black">
                      <td className="border-r border-black p-2">
                        <strong>{r.studentName}</strong> ({r.studentNis}) · {r.className}
                      </td>
                      <td className="border-r border-black p-2 font-mono">
                        {r.method} — {r.label}
                      </td>
                      <td className="border-r border-black p-2">{r.requestedByName}</td>
                      <td className="p-2">
                        {canConfirmRequest ? (
                          r.requestedByUserId === user.id ? (
                            <span className="font-mono text-[11px]">Menunggu staf/admin kedua</span>
                          ) : (
                            <div className="flex gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleConfirmBioRequest(r.id)}
                                className="border border-black bg-black px-2.5 py-1 text-[11px] font-bold text-white"
                              >
                                Konfirmasi Aktif
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRejectBioRequest(r.id)}
                                className="border border-black px-2 py-1 text-[11px] font-bold"
                              >
                                Tolak
                              </button>
                            </div>
                          )
                        ) : (
                          <span className="font-mono text-[11px]">Menunggu verifikasi Keuangan</span>
                        )}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full border-collapse border border-black text-xs">
            <thead>
              <tr className="border-b border-black bg-neutral-100">
                <th className="border-r border-black p-2 text-left">Santri</th>
                <th className="border-r border-black p-2 text-left">Metode</th>
                <th className="border-r border-black p-2 text-left">Label</th>
                <th className="border-r border-black p-2 text-left">Status</th>
                <th className="border-r border-black p-2 text-left">Disetujui Oleh</th>
                <th className="p-2 text-left">Tindakan</th>
              </tr>
            </thead>
            <tbody>
              {bioCreds.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-3 text-center">
                    Belum ada kredensial biometrik / kartu NFC terdaftar. Klik tombol + Biometrik /
                    NFC pada daftar santri di atas.
                  </td>
                </tr>
              )}
              {bioCreds.map((b) => (
                <tr key={b.id} className="border-b border-black">
                  <td className="border-r border-black p-2">
                    <strong>{b.studentName}</strong> ({b.studentNis}) · {b.className}
                  </td>
                  <td className="border-r border-black p-2 font-mono">{b.method}</td>
                  <td className="border-r border-black p-2">{b.label}</td>
                  <td className="border-r border-black p-2 font-mono font-bold">
                    {b.status}
                    {b.isLocked ? ' (BEKU 3x)' : ''}
                  </td>
                  <td className="border-r border-black p-2">
                    {b.enrolledByName} → {b.confirmedByName}
                  </td>
                  <td className="p-2">
                    {b.status === 'AKTIF' ? (
                      <button
                        type="button"
                        onClick={() => handleRevokeBiometric(b.id)}
                        className="border border-black px-2 py-0.5 text-[11px] font-bold hover:bg-neutral-200"
                      >
                        Nonaktifkan
                      </button>
                    ) : (
                      <span className="font-mono text-[11px]">Nonaktif</span>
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
