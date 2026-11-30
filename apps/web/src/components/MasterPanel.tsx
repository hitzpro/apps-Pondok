import { useEffect, useState } from 'react'
import { formatRupiah, STUDENT_STATUSES, type StudentStatus } from '@pondok/shared'
import { apiFetch, type PublicUser } from '../api.ts'
import { isSafeStudentImageUrl, readAndCompressStudentPhotoFile } from '../photo.ts'
import { readXlsxFirstSheet } from '../xlsx.ts'

interface AcademicYear {
  id: string
  name: string
  isActive: boolean
}

interface SchoolClass {
  id: string
  academicYearId: string
  name: string
  level: string
  gender: 'PUTRA' | 'PUTRI'
  waliKelasUserId: string | null
}

interface Guardian {
  id: string
  fullName: string
  whatsappNumber: string
  whatsappVerified: boolean
}

interface Student {
  id: string
  nis: string
  fullName: string
  classId: string
  className: string
  absenNo: number
  photoUrl: string
  guardianId: string
  guardianName: string
  guardianWhatsapp: string
  status: StudentStatus
  dailyLimitRupiah: number
  vaNumber: string
  balanceRupiah: number | null
}

interface Umkm {
  id: string
  name: string
  category: string
  settlementRule: string
  balanceRupiah: number
}

const STUDENTS_PER_PAGE = 10

function toCsvCell(val: unknown): string {
  if (val === null || val === undefined) return ''
  const str = String(val).trim()
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

export function MasterPanel({ user }: { user: PublicUser }) {
  const [academicYears, setAcademicYears] = useState<AcademicYear[]>([])
  const [classes, setClasses] = useState<SchoolClass[]>([])
  const [guardians, setGuardians] = useState<Guardian[]>([])
  const [students, setStudents] = useState<Student[]>([])
  const [umkmList, setUmkmList] = useState<Umkm[]>([])
  const [users, setUsers] = useState<PublicUser[]>([])

  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  // Forms
  const [ayName, setAyName] = useState('')
  const [clsName, setClsName] = useState('')
  const [clsLevel, setClsLevel] = useState('')
  const [clsGender, setClsGender] = useState<'PUTRA' | 'PUTRI'>('PUTRA')
  const [clsAyId, setClsAyId] = useState('')
  const [clsWaliId, setClsWaliId] = useState('')

  const [walName, setWalName] = useState('')
  const [walWa, setWalWa] = useState('')

  const [stuNis, setStuNis] = useState('')
  const [stuName, setStuName] = useState('')
  const [stuClassId, setStuClassId] = useState('')
  const [stuAbsen, setStuAbsen] = useState('1')
  const [stuPhotoMode, setStuPhotoMode] = useState<'UPLOAD' | 'URL'>('UPLOAD')
  const [stuPhoto, setStuPhoto] = useState('')
  const [stuGuardianId, setStuGuardianId] = useState('')

  // Searchbar & Paginasi Daftar Santri
  const [studentSearch, setStudentSearch] = useState('')
  const [studentClassFilter, setStudentClassFilter] = useState('')
  const [studentPage, setStudentPage] = useState(1)

  // Editor foto inline per baris santri
  const [editingPhotoId, setEditingPhotoId] = useState<string | null>(null)
  const [rowPhotoMode, setRowPhotoMode] = useState<'UPLOAD' | 'URL'>('UPLOAD')
  const [rowPhotoValue, setRowPhotoValue] = useState('')
  const [savingPhoto, setSavingPhoto] = useState(false)

  const [umkName, setUmkName] = useState('')
  const [umkCategory, setUmkCategory] = useState<'KOPERASI' | 'KANTIN' | 'LAUNDRY'>('KOPERASI')
  const [umkUserId, setUmkUserId] = useState('')

  // 2 Opsi Import Santri: Upload File (Excel/CSV) vs Input CSV Manual
  const [importMode, setImportMode] = useState<'FILE' | 'MANUAL'>('FILE')
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null)
  const [uploadedFileCsv, setUploadedFileCsv] = useState('')
  const [uploadedRowCount, setUploadedRowCount] = useState(0)
  const [csvText, setCsvText] = useState(
    'nis,nama,kelas,jenjang,gender,absen,nama_wali,wa_wali,foto_url\n2026010,Zaid Mubarak,7A Putra (Pilot),MTs Kelas 7,PUTRA,6,Bpk. Hasan,081234567010,',
  )
  const [csvErrors, setCsvErrors] = useState<Array<{ line: number; message: string }>>([])

  const isAdmin = user.role === 'ADMIN_KEUANGAN'
  const canCreateStudentOrGuardian = isAdmin || user.role === 'WALI_KELAS'

  async function loadAll() {
    try {
      const [ayRes, clsRes, walRes, stuRes] = await Promise.all([
        apiFetch<{ academicYears: AcademicYear[] }>('/api/master/academic-years'),
        apiFetch<{ classes: SchoolClass[] }>('/api/master/classes'),
        apiFetch<{ guardians: Guardian[] }>('/api/master/guardians'),
        apiFetch<{ students: Student[] }>('/api/master/students'),
      ])
      setAcademicYears(ayRes.academicYears)
      setClasses(clsRes.classes)
      setGuardians(walRes.guardians)
      setStudents(stuRes.students)

      if (ayRes.academicYears[0] && !clsAyId) setClsAyId(ayRes.academicYears[0].id)
      if (clsRes.classes[0] && !stuClassId) setStuClassId(clsRes.classes[0].id)
      if (walRes.guardians[0] && !stuGuardianId) setStuGuardianId(walRes.guardians[0].id)

      if (user.role !== 'WALI_KELAS') {
        const umkRes = await apiFetch<{ umkm: Umkm[] }>('/api/master/umkm')
        setUmkmList(umkRes.umkm)
      }
      if (isAdmin) {
        const usrRes = await apiFetch<{ users: PublicUser[] }>('/api/users')
        setUsers(usrRes.users)
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat data master')
    }
  }

  useEffect(() => {
    void loadAll()
  }, [user.id])

  async function handleCreateAy(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    setErr(null)
    try {
      await apiFetch('/api/master/academic-years', {
        method: 'POST',
        body: JSON.stringify({ name: ayName, isActive: true }),
      })
      setAyName('')
      setMsg('Tahun ajaran ditambahkan.')
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menambah tahun ajaran')
    }
  }

  async function handleCreateClass(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    setErr(null)
    try {
      await apiFetch('/api/master/classes', {
        method: 'POST',
        body: JSON.stringify({
          academicYearId: clsAyId,
          name: clsName,
          level: clsLevel,
          gender: clsGender,
          waliKelasUserId: clsWaliId || null,
        }),
      })
      setClsName('')
      setClsLevel('')
      setMsg('Kelas berhasil ditambahkan.')
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menambah kelas')
    }
  }

  async function handleCreateGuardian(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    setErr(null)
    try {
      await apiFetch('/api/master/guardians', {
        method: 'POST',
        body: JSON.stringify({ fullName: walName, whatsappNumber: walWa, whatsappVerified: true }),
      })
      setWalName('')
      setWalWa('')
      setMsg('Data wali berhasil ditambahkan.')
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menambah wali')
    }
  }

  async function handleNewStudentPhotoFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setErr(null)
    try {
      const compressed = await readAndCompressStudentPhotoFile(file)
      setStuPhoto(compressed)
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Gagal membaca file foto')
    }
  }

  async function handleRowPhotoFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setErr(null)
    try {
      const compressed = await readAndCompressStudentPhotoFile(file)
      setRowPhotoValue(compressed)
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Gagal membaca file foto')
    }
  }

  function openPhotoEditor(stu: Student) {
    setEditingPhotoId(stu.id)
    setErr(null)
    setMsg(null)
    if (stu.photoUrl.startsWith('http://') || stu.photoUrl.startsWith('https://')) {
      setRowPhotoMode('URL')
      setRowPhotoValue(stu.photoUrl)
    } else if (stu.photoUrl.startsWith('data:image/')) {
      setRowPhotoMode('UPLOAD')
      setRowPhotoValue(stu.photoUrl)
    } else {
      setRowPhotoMode('UPLOAD')
      setRowPhotoValue('')
    }
  }

  async function handleSaveRowPhoto(studentId: string, overrideValue?: string) {
    setSavingPhoto(true)
    setErr(null)
    setMsg(null)
    try {
      const nextVal = overrideValue !== undefined ? overrideValue : rowPhotoValue.trim()
      await apiFetch(`/api/master/students/${studentId}/photo`, {
        method: 'PATCH',
        body: JSON.stringify({ photoUrl: nextVal }),
      })
      setEditingPhotoId(null)
      setRowPhotoValue('')
      setMsg(nextVal ? 'Foto santri berhasil disimpan.' : 'Foto santri dikosongkan.')
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menyimpan foto santri')
    } finally {
      setSavingPhoto(false)
    }
  }

  async function handleCreateStudent(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    setErr(null)
    try {
      await apiFetch('/api/master/students', {
        method: 'POST',
        body: JSON.stringify({
          nis: stuNis,
          fullName: stuName,
          classId: stuClassId,
          absenNo: Number(stuAbsen),
          photoUrl: stuPhoto.trim() || `/foto-placeholder/${stuNis}`,
          guardianId: stuGuardianId,
          status: 'AKTIF',
        }),
      })
      setStuNis('')
      setStuName('')
      setStuPhoto('')
      setMsg('Santri baru & dompet ledger berhasil dibuat.')
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menambah santri')
    }
  }

  async function handleChangeStatus(studentId: string, nextStatus: StudentStatus) {
    setMsg(null)
    setErr(null)
    try {
      await apiFetch(`/api/master/students/${studentId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: nextStatus,
          reason: `Perubahan status ke ${nextStatus} melalui Data Master`,
        }),
      })
      setMsg(`Status santri diubah ke ${nextStatus}.`)
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengubah status')
    }
  }

  async function handleCreateUmkm(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    setErr(null)
    try {
      await apiFetch('/api/master/umkm', {
        method: 'POST',
        body: JSON.stringify({
          name: umkName,
          category: umkCategory,
          userId: umkUserId,
          settlementRule: 'HARIAN',
        }),
      })
      setUmkName('')
      setMsg('UMKM & akun hak UMKM berhasil dibuat.')
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menambah UMKM')
    }
  }

  async function handleImportFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setErr(null)
    setMsg(null)
    setCsvErrors([])
    const lowerName = file.name.toLowerCase()
    try {
      if (lowerName.endsWith('.xlsx')) {
        const rows = await readXlsxFirstSheet(file)
        const nonEmptyRows = rows.filter((row) =>
          row.some((cell) => cell !== null && cell !== undefined && String(cell).trim() !== ''),
        )
        const csvLines = nonEmptyRows.map((row) => row.map(toCsvCell).join(','))
        const joined = csvLines.join('\n')
        setUploadedFileName(file.name)
        setUploadedFileCsv(joined)
        setUploadedRowCount(Math.max(0, nonEmptyRows.length - 1))
      } else if (lowerName.endsWith('.csv') || file.type === 'text/csv') {
        const text = await file.text()
        const lineCount = text
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.length > 0).length
        setUploadedFileName(file.name)
        setUploadedFileCsv(text)
        setUploadedRowCount(Math.max(0, lineCount - 1))
      } else {
        setErr(
          'Format file belum didukung. Gunakan file Excel (.xlsx) atau CSV (.csv). Jika memakai file .xls lama, silakan Save As ke .xlsx atau .csv di Excel.',
        )
      }
    } catch (error) {
      setErr(
        error instanceof Error
          ? `Gagal membaca file: ${error.message}`
          : 'Gagal membaca file Excel/CSV',
      )
    }
  }

  function handleDownloadTemplateCsv() {
    const sample =
      'nis,nama,kelas,jenjang,gender,absen,nama_wali,wa_wali,foto_url\n' +
      '2026010,Zaid Mubarak,7A Putra (Pilot),MTs Kelas 7,PUTRA,6,Bpk. Hasan,081234567010,\n' +
      '2026011,Salman Al-Farisi,7A Putra (Pilot),MTs Kelas 7,PUTRA,7,Ibu Siti,081234567011,\n'
    const blob = new Blob([sample], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'template_impor_santri_pondok_trx.csv'
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  async function runImportPayload(payloadCsv: string) {
    setMsg(null)
    setErr(null)
    setCsvErrors([])
    try {
      const res = await apiFetch<{
        importedCount: number
        errors: Array<{ line: number; message: string }>
      }>('/api/master/import-csv', {
        method: 'POST',
        body: JSON.stringify({ csvText: payloadCsv }),
      })
      setMsg(`Impor selesai: ${res.importedCount} santri berhasil dimuat.`)
      setCsvErrors(res.errors)
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengimpor data santri')
    }
  }

  async function handleImportCsv(e: React.FormEvent) {
    e.preventDefault()
    await runImportPayload(csvText)
  }

  async function handleImportUploadedFile(e: React.FormEvent) {
    e.preventDefault()
    if (!uploadedFileCsv.trim()) {
      setErr('Pilih file Excel (.xlsx) atau CSV (.csv) terlebih dahulu.')
      return
    }
    await runImportPayload(uploadedFileCsv)
  }

  const waliUsers = users.filter((u) => u.role === 'WALI_KELAS')
  const umkmUsers = users.filter((u) => u.role === 'UMKM')

  // Filter & Paginasi Daftar Santri (>10 data per halaman)
  const searchTerm = studentSearch.trim().toLowerCase()
  const filteredStudents = students.filter((s) => {
    if (studentClassFilter && s.classId !== studentClassFilter) return false
    if (!searchTerm) return true
    return (
      s.fullName.toLowerCase().includes(searchTerm) ||
      s.nis.toLowerCase().includes(searchTerm) ||
      s.vaNumber.toLowerCase().includes(searchTerm) ||
      s.guardianName.toLowerCase().includes(searchTerm)
    )
  })
  const totalPages = Math.max(1, Math.ceil(filteredStudents.length / STUDENTS_PER_PAGE))
  const safePage = Math.min(studentPage, totalPages)
  const pageStart = (safePage - 1) * STUDENTS_PER_PAGE
  const paginatedStudents = filteredStudents.slice(pageStart, pageStart + STUDENTS_PER_PAGE)

  const tableColSpan =
    (user.role !== 'WALI_KELAS' ? 8 : 7) + 1 // +1 kolom Foto

  return (
    <div className="space-y-6">
      {msg && <div className="border border-black bg-neutral-100 p-3 text-sm">{msg}</div>}
      {err && <div className="border border-black bg-neutral-100 p-3 text-sm font-bold">{err}</div>}

      {/* Tahun Ajaran & Kelas */}
      <div className="grid gap-6 md:grid-cols-2">
        <section className="border border-black p-4">
          <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">Tahun Ajaran</h3>
          <ul className="mt-3 space-y-1 text-sm">
            {academicYears.length === 0 && <li className="text-xs">Belum ada tahun ajaran.</li>}
            {academicYears.map((ay) => (
              <li key={ay.id} className="flex justify-between border border-black px-2 py-1">
                <span>{ay.name}</span>
                <span className="font-mono text-xs">{ay.isActive ? 'AKTIF' : 'ARSIP'}</span>
              </li>
            ))}
          </ul>
          {isAdmin && (
            <form onSubmit={handleCreateAy} className="mt-3 flex gap-2">
              <input
                type="text"
                required
                placeholder="2026/2027"
                value={ayName}
                onChange={(e) => setAyName(e.target.value)}
                className="flex-1 border border-black px-2 py-1 text-sm"
              />
              <button
                type="submit"
                className="border border-black bg-black px-3 py-1 text-xs font-bold text-white"
              >
                Tambah
              </button>
            </form>
          )}
        </section>

        <section className="border border-black p-4">
          <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">Daftar Kelas</h3>
          <ul className="mt-3 space-y-1 text-sm">
            {classes.length === 0 && <li className="text-xs">Belum ada kelas.</li>}
            {classes.map((c) => (
              <li key={c.id} className="flex justify-between border border-black px-2 py-1">
                <span>
                  {c.name} ({c.level})
                </span>
                <span className="font-mono text-xs">{c.gender}</span>
              </li>
            ))}
          </ul>
          {isAdmin && (
            <form onSubmit={handleCreateClass} className="mt-3 grid grid-cols-2 gap-2">
              <select
                value={clsAyId}
                onChange={(e) => setClsAyId(e.target.value)}
                required
                className="border border-black px-2 py-1 text-xs"
              >
                <option value="">Pilih Tahun Ajaran</option>
                {academicYears.map((ay) => (
                  <option key={ay.id} value={ay.id}>
                    {ay.name}
                  </option>
                ))}
              </select>
              <select
                value={clsGender}
                onChange={(e) => setClsGender(e.target.value as 'PUTRA' | 'PUTRI')}
                className="border border-black px-2 py-1 text-xs"
              >
                <option value="PUTRA">PUTRA</option>
                <option value="PUTRI">PUTRI</option>
              </select>
              <input
                type="text"
                required
                placeholder="Nama kelas (7B Putra)"
                value={clsName}
                onChange={(e) => setClsName(e.target.value)}
                className="border border-black px-2 py-1 text-xs"
              />
              <input
                type="text"
                required
                placeholder="Jenjang (MTs 7)"
                value={clsLevel}
                onChange={(e) => setClsLevel(e.target.value)}
                className="border border-black px-2 py-1 text-xs"
              />
              <select
                value={clsWaliId}
                onChange={(e) => setClsWaliId(e.target.value)}
                className="col-span-2 border border-black px-2 py-1 text-xs"
              >
                <option value="">Wali Kelas (opsional)</option>
                {waliUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.fullName}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="col-span-2 border border-black bg-black px-3 py-1 text-xs font-bold text-white"
              >
                Tambah Kelas
              </button>
            </form>
          )}
        </section>
      </div>

      {/* Wali & Tambah Santri */}
      {canCreateStudentOrGuardian && (
        <div className="grid gap-6 md:grid-cols-2">
          <section className="border border-black p-4">
            <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
              Tambah Wali Murid
            </h3>
            <form onSubmit={handleCreateGuardian} className="mt-3 space-y-2">
              <input
                type="text"
                required
                placeholder="Nama Wali"
                value={walName}
                onChange={(e) => setWalName(e.target.value)}
                className="w-full border border-black px-2 py-1 text-sm"
              />
              <input
                type="text"
                required
                placeholder="No. WhatsApp (0812...)"
                value={walWa}
                onChange={(e) => setWalWa(e.target.value)}
                className="w-full border border-black px-2 py-1 font-mono text-sm"
              />
              <button
                type="submit"
                className="border border-black bg-black px-3 py-1.5 text-xs font-bold text-white"
              >
                Simpan Wali ({guardians.length} terdaftar)
              </button>
            </form>
          </section>

          <section className="border border-black p-4">
            <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
              Tambah Santri Baru
            </h3>
            <form onSubmit={handleCreateStudent} className="mt-3 grid grid-cols-2 gap-2">
              <input
                type="text"
                required
                placeholder="NIS"
                value={stuNis}
                onChange={(e) => setStuNis(e.target.value)}
                className="border border-black px-2 py-1 font-mono text-xs"
              />
              <input
                type="number"
                required
                min={1}
                placeholder="No. Absen"
                value={stuAbsen}
                onChange={(e) => setStuAbsen(e.target.value)}
                className="border border-black px-2 py-1 font-mono text-xs"
              />
              <input
                type="text"
                required
                placeholder="Nama Lengkap Santri"
                value={stuName}
                onChange={(e) => setStuName(e.target.value)}
                className="col-span-2 border border-black px-2 py-1 text-xs"
              />
              <select
                required
                value={stuClassId}
                onChange={(e) => setStuClassId(e.target.value)}
                className="border border-black px-2 py-1 text-xs"
              >
                <option value="">Pilih Kelas</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <select
                required
                value={stuGuardianId}
                onChange={(e) => setStuGuardianId(e.target.value)}
                className="border border-black px-2 py-1 text-xs"
              >
                <option value="">Pilih Wali</option>
                {guardians.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.fullName} ({g.whatsappNumber})
                  </option>
                ))}
              </select>

              {/* Pilihan Foto Santri: Upload File atau URL */}
              <div className="col-span-2 border border-black p-2 space-y-2 bg-neutral-100">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="font-bold uppercase">Foto Santri (Opsional)</span>
                  <div className="flex gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setStuPhotoMode('UPLOAD')
                        setStuPhoto('')
                      }}
                      className={`border border-black px-2 py-0.5 font-bold ${
                        stuPhotoMode === 'UPLOAD' ? 'bg-black text-white' : 'bg-white'
                      }`}
                    >
                      Upload Foto
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setStuPhotoMode('URL')
                        if (stuPhoto.startsWith('data:image/')) setStuPhoto('')
                      }}
                      className={`border border-black px-2 py-0.5 font-bold ${
                        stuPhotoMode === 'URL' ? 'bg-black text-white' : 'bg-white'
                      }`}
                    >
                      Pakai URL
                    </button>
                  </div>
                </div>

                {stuPhotoMode === 'UPLOAD' ? (
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={handleNewStudentPhotoFile}
                    className="w-full text-xs"
                  />
                ) : (
                  <input
                    type="url"
                    placeholder="https://contoh.com/foto-santri.jpg"
                    value={stuPhoto}
                    onChange={(e) => setStuPhoto(e.target.value)}
                    className="w-full border border-black bg-white px-2 py-1 text-xs"
                  />
                )}

                {isSafeStudentImageUrl(stuPhoto) && (
                  <div className="flex items-center gap-2">
                    <img
                      src={stuPhoto}
                      alt="Preview foto santri"
                      className="h-12 w-12 border border-black object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => setStuPhoto('')}
                      className="border border-black bg-white px-2 py-0.5 text-[11px]"
                    >
                      Hapus Pilihan Foto
                    </button>
                  </div>
                )}
              </div>

              <button
                type="submit"
                className="col-span-2 border border-black bg-black px-3 py-1.5 text-xs font-bold text-white"
              >
                Simpan Santri & Buat Dompet
              </button>
            </form>
          </section>
        </div>
      )}

      {/* Tabel Santri + Searchbar + Kolom Foto + Paginasi (>10 data) */}
      <section className="border border-black p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black pb-2">
          <h3 className="text-sm font-bold uppercase">
            Daftar Santri ({filteredStudents.length}
            {filteredStudents.length !== students.length ? ` dari ${students.length}` : ''})
          </h3>
          <div className="flex flex-wrap gap-2">
            <select
              value={studentClassFilter}
              onChange={(e) => {
                setStudentClassFilter(e.target.value)
                setStudentPage(1)
              }}
              className="border border-black bg-white px-2 py-1 text-xs"
            >
              <option value="">Semua Kelas</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <input
              type="text"
              placeholder="Cari nama, NIS, VA, atau wali..."
              value={studentSearch}
              onChange={(e) => {
                setStudentSearch(e.target.value)
                setStudentPage(1)
              }}
              className="w-56 border border-black px-2 py-1 text-xs"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse border border-black text-xs">
            <thead>
              <tr className="border-b border-black bg-neutral-100">
                <th className="border-r border-black p-2 text-left">Foto</th>
                <th className="border-r border-black p-2 text-left">NIS</th>
                <th className="border-r border-black p-2 text-left">No. VA Tetap</th>
                <th className="border-r border-black p-2 text-left">Nama</th>
                <th className="border-r border-black p-2 text-left">Kelas / Absen</th>
                <th className="border-r border-black p-2 text-left">Wali (WA)</th>
                <th className="border-r border-black p-2 text-right">Limit Harian</th>
                {user.role !== 'WALI_KELAS' && (
                  <th className="border-r border-black p-2 text-right">Saldo Dompet</th>
                )}
                <th className="p-2 text-left">Status</th>
              </tr>
            </thead>
            <tbody>
              {paginatedStudents.length === 0 && (
                <tr>
                  <td colSpan={tableColSpan} className="p-3 text-center">
                    {students.length === 0
                      ? 'Belum ada santri. Tambah manual, impor file Excel/CSV, atau muat data pilot di Ringkasan.'
                      : 'Tidak ada data santri yang cocok dengan pencarian.'}
                  </td>
                </tr>
              )}
              {paginatedStudents.map((s) => {
                const hasRealPhoto = isSafeStudentImageUrl(s.photoUrl)
                const isEditingThis = editingPhotoId === s.id
                return (
                  <tr key={s.id} className="border-b border-black align-top">
                    <td className="border-r border-black p-2 min-w-[130px]">
                      <div className="flex items-center gap-2">
                        {hasRealPhoto ? (
                          <img
                            src={s.photoUrl}
                            alt={s.fullName}
                            className="h-10 w-10 shrink-0 border border-black object-cover"
                          />
                        ) : (
                          <div className="flex h-10 w-16 shrink-0 items-center justify-center border border-dashed border-black bg-neutral-100 text-center text-[10px] leading-tight">
                            Belum ada foto
                          </div>
                        )}
                        {canCreateStudentOrGuardian && (
                          <button
                            type="button"
                            onClick={() =>
                              isEditingThis ? setEditingPhotoId(null) : openPhotoEditor(s)
                            }
                            className="border border-black bg-white px-2 py-1 text-[10px] font-bold hover:bg-neutral-200"
                          >
                            {isEditingThis ? 'Tutup' : hasRealPhoto ? 'Ubah' : 'Unggah'}
                          </button>
                        )}
                      </div>

                      {isEditingThis && canCreateStudentOrGuardian && (
                        <div className="mt-2 border border-black bg-neutral-100 p-2 space-y-2 w-60">
                          <div className="flex gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setRowPhotoMode('UPLOAD')
                                if (!rowPhotoValue.startsWith('data:image/')) setRowPhotoValue('')
                              }}
                              className={`border border-black px-2 py-0.5 text-[10px] font-bold ${
                                rowPhotoMode === 'UPLOAD' ? 'bg-black text-white' : 'bg-white'
                              }`}
                            >
                              Upload Foto
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRowPhotoMode('URL')
                                if (rowPhotoValue.startsWith('data:image/')) setRowPhotoValue('')
                              }}
                              className={`border border-black px-2 py-0.5 text-[10px] font-bold ${
                                rowPhotoMode === 'URL' ? 'bg-black text-white' : 'bg-white'
                              }`}
                            >
                              Via URL
                            </button>
                          </div>

                          {rowPhotoMode === 'UPLOAD' ? (
                            <input
                              type="file"
                              accept="image/jpeg,image/png,image/webp"
                              onChange={handleRowPhotoFile}
                              className="w-full text-[11px]"
                            />
                          ) : (
                            <input
                              type="url"
                              placeholder="https://contoh.com/foto.jpg"
                              value={rowPhotoValue}
                              onChange={(e) => setRowPhotoValue(e.target.value)}
                              className="w-full border border-black bg-white px-2 py-1 text-[11px]"
                            />
                          )}

                          {isSafeStudentImageUrl(rowPhotoValue) && (
                            <img
                              src={rowPhotoValue}
                              alt="Preview foto baru"
                              className="h-14 w-14 border border-black object-cover"
                            />
                          )}

                          <div className="flex flex-wrap gap-1">
                            <button
                              type="button"
                              disabled={savingPhoto || !rowPhotoValue.trim()}
                              onClick={() => handleSaveRowPhoto(s.id)}
                              className="border border-black bg-black px-2 py-1 text-[10px] font-bold text-white disabled:opacity-50"
                            >
                              {savingPhoto ? 'Menyimpan...' : 'Simpan Foto'}
                            </button>
                            {hasRealPhoto && (
                              <button
                                type="button"
                                disabled={savingPhoto}
                                onClick={() => handleSaveRowPhoto(s.id, '')}
                                className="border border-black bg-white px-2 py-1 text-[10px]"
                              >
                                Hapus Foto
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </td>
                    <td className="border-r border-black p-2 font-mono">{s.nis}</td>
                    <td className="border-r border-black p-2 font-mono font-bold">{s.vaNumber}</td>
                    <td className="border-r border-black p-2 font-bold">{s.fullName}</td>
                    <td className="border-r border-black p-2">
                      {s.className} (#{s.absenNo})
                    </td>
                    <td className="border-r border-black p-2">
                      {s.guardianName} ({s.guardianWhatsapp})
                    </td>
                    <td className="border-r border-black p-2 text-right font-mono">
                      {formatRupiah(s.dailyLimitRupiah)}
                    </td>
                    {user.role !== 'WALI_KELAS' && (
                      <td className="border-r border-black p-2 text-right font-mono font-bold">
                        {s.balanceRupiah !== null ? formatRupiah(s.balanceRupiah) : '-'}
                      </td>
                    )}
                    <td className="p-2">
                      {canCreateStudentOrGuardian ? (
                        <select
                          value={s.status}
                          onChange={(e) => handleChangeStatus(s.id, e.target.value as StudentStatus)}
                          className="border border-black px-1 py-0.5 text-xs"
                        >
                          {STUDENT_STATUSES.map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="font-mono">{s.status}</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        {/* Paginasi (>10 data) */}
        {filteredStudents.length > STUDENTS_PER_PAGE && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
            <span className="font-mono">
              Menampilkan {pageStart + 1}–
              {Math.min(pageStart + STUDENTS_PER_PAGE, filteredStudents.length)} dari{' '}
              {filteredStudents.length} santri (Halaman {safePage} / {totalPages})
            </span>
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setStudentPage((p) => Math.max(1, p - 1))}
                className="border border-black px-2.5 py-1 font-bold disabled:opacity-40"
              >
                Sebelumnya
              </button>
              {Array.from({ length: totalPages }, (_, idx) => idx + 1).map((pageNum) => (
                <button
                  key={pageNum}
                  type="button"
                  onClick={() => setStudentPage(pageNum)}
                  className={`border border-black px-2.5 py-1 font-mono font-bold ${
                    pageNum === safePage ? 'bg-black text-white' : 'bg-white'
                  }`}
                >
                  {pageNum}
                </button>
              ))}
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setStudentPage((p) => Math.min(totalPages, p + 1))}
                className="border border-black px-2.5 py-1 font-bold disabled:opacity-40"
              >
                Berikutnya
              </button>
            </div>
          </div>
        )}
      </section>

      {/* UMKM */}
      {user.role !== 'WALI_KELAS' && (
        <section className="border border-black p-4">
          <h3 className="border-b border-black pb-2 text-sm font-bold uppercase">
            Unit Usaha / UMKM ({umkmList.length})
          </h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full border-collapse border border-black text-xs">
              <thead>
                <tr className="border-b border-black bg-neutral-100">
                  <th className="border-r border-black p-2 text-left">Nama UMKM</th>
                  <th className="border-r border-black p-2 text-left">Kategori</th>
                  <th className="border-r border-black p-2 text-left">Aturan Settlement</th>
                  <th className="p-2 text-right">Saldo Hak UMKM</th>
                </tr>
              </thead>
              <tbody>
                {umkmList.length === 0 && (
                  <tr>
                    <td colSpan={4} className="p-2 text-center">
                      Belum ada UMKM terdaftar.
                    </td>
                  </tr>
                )}
                {umkmList.map((u) => (
                  <tr key={u.id} className="border-b border-black">
                    <td className="border-r border-black p-2 font-bold">{u.name}</td>
                    <td className="border-r border-black p-2 font-mono">{u.category}</td>
                    <td className="border-r border-black p-2 font-mono">{u.settlementRule}</td>
                    <td className="p-2 text-right font-mono">{formatRupiah(u.balanceRupiah)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {isAdmin && (
            <form onSubmit={handleCreateUmkm} className="mt-3 flex flex-wrap gap-2">
              <input
                type="text"
                required
                placeholder="Nama UMKM (Koperasi Pusat)"
                value={umkName}
                onChange={(e) => setUmkName(e.target.value)}
                className="border border-black px-2 py-1 text-xs"
              />
              <select
                value={umkCategory}
                onChange={(e) =>
                  setUmkCategory(e.target.value as 'KOPERASI' | 'KANTIN' | 'LAUNDRY')
                }
                className="border border-black px-2 py-1 text-xs"
              >
                <option value="KOPERASI">KOPERASI</option>
                <option value="KANTIN">KANTIN</option>
                <option value="LAUNDRY">LAUNDRY</option>
              </select>
              <select
                required
                value={umkUserId}
                onChange={(e) => setUmkUserId(e.target.value)}
                className="border border-black px-2 py-1 text-xs"
              >
                <option value="">Pilih Akun User UMKM</option>
                {umkmUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.fullName} ({u.username})
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="border border-black bg-black px-3 py-1 text-xs font-bold text-white"
              >
                Tambah UMKM
              </button>
            </form>
          )}
        </section>
      )}

      {/* Impor Data Santri: 2 Opsi (Upload Excel/CSV vs Input Manual) */}
      {canCreateStudentOrGuardian && (
        <section className="border border-black p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black pb-2">
            <h3 className="text-sm font-bold uppercase">Impor Massal Santri, Kelas & Wali</h3>
            <div className="flex flex-wrap gap-1.5 text-xs">
              <button
                type="button"
                onClick={() => setImportMode('FILE')}
                className={`border border-black px-3 py-1 font-bold ${
                  importMode === 'FILE' ? 'bg-black text-white' : 'bg-white'
                }`}
              >
                Opsi 1: Upload File Excel (.xlsx) / CSV
              </button>
              <button
                type="button"
                onClick={() => setImportMode('MANUAL')}
                className={`border border-black px-3 py-1 font-bold ${
                  importMode === 'MANUAL' ? 'bg-black text-white' : 'bg-white'
                }`}
              >
                Opsi 2: Input CSV Manual
              </button>
              <button
                type="button"
                onClick={handleDownloadTemplateCsv}
                className="border border-black bg-neutral-100 px-3 py-1 font-bold hover:bg-neutral-200"
              >
                Unduh Template (.csv)
              </button>
            </div>
          </div>

          <p className="text-xs">
            Urutan kolom:{' '}
            <code>nis, nama, kelas, jenjang, gender (PUTRA/PUTRI), absen, nama_wali, wa_wali, foto_url (opsional)</code>
          </p>

          {importMode === 'FILE' ? (
            <form onSubmit={handleImportUploadedFile} className="space-y-3">
              <div className="border border-black bg-neutral-100 p-3 space-y-2">
                <label className="block text-xs font-bold uppercase">
                  Pilih File Excel (.xlsx) atau CSV (.csv)
                </label>
                <input
                  type="file"
                  accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
                  onChange={handleImportFileSelected}
                  className="w-full text-xs"
                />
                {uploadedFileName && (
                  <div className="border border-black bg-white p-2 text-xs font-mono">
                    File dipilih: <strong>{uploadedFileName}</strong> · Terbaca ±{uploadedRowCount}{' '}
                    baris data santri.
                  </div>
                )}
              </div>
              <button
                type="submit"
                disabled={!uploadedFileCsv}
                className="border border-black bg-black px-4 py-1.5 text-xs font-bold text-white disabled:opacity-50"
              >
                Jalankan Impor File
              </button>
            </form>
          ) : (
            <form onSubmit={handleImportCsv} className="space-y-2">
              <textarea
                rows={4}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                className="w-full border border-black p-2 font-mono text-xs"
              />
              <button
                type="submit"
                className="border border-black bg-black px-4 py-1.5 text-xs font-bold text-white"
              >
                Jalankan Impor CSV Manual
              </button>
            </form>
          )}

          {csvErrors.length > 0 && (
            <div className="mt-3 border border-black p-2 text-xs">
              <p className="font-bold">Laporan Kesalahan Baris:</p>
              <ul className="mt-1 list-disc pl-5 font-mono">
                {csvErrors.map((ce, idx) => (
                  <li key={idx}>
                    Baris {ce.line}: {ce.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  )
}
