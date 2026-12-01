import { useEffect, useState } from 'react'
import {
  formatRupiah,
  formatWib,
  type CollectiveWithdrawalStatus,
  type WhatsappOutboxStatus,
} from '@pondok/shared'
import { apiFetch, type PublicUser } from '../api.ts'

interface WhatsappOutboxRow {
  id: string
  studentName: string
  studentNis: string
  className: string
  guardianName: string
  whatsappNumber: string
  eventType: string
  messageText: string
  status: WhatsappOutboxStatus
  attempts: number
  createdAt: string
  sentAt: string | null
}

interface CollectiveFundRow {
  id: string
  name: string
  description: string
  targetAmountPerStudentRupiah: number
  targetClassId: string | null
  targetClassName: string
  collectiveBalanceRupiah: number
  advanceBalanceRupiah: number
  pendingWithdrawalCount: number
  disbursedTotalRupiah: number
  totalTargetStudents: number
  paidCount: number
  unpaidCount: number
  createdByName: string
  createdAt: string
}

interface ClassOption {
  id: string
  name: string
}

interface StudentStatusRow {
  studentId: string
  nis: string
  fullName: string
  classId: string
  className: string
  absenNo: number
  photoUrl: string
  pinStatus: 'AKTIF' | 'BELUM_ADA' | 'TERKUNCI'
  walletBalanceRupiah: number
  paid: boolean
  totalPaidRupiah: number
  lastPaidAt: string | null
  lastAuthMethod: string | null
}

interface ContributionRow {
  id: string
  studentId: string | null
  studentName: string | null
  studentNis: string | null
  className: string | null
  source: string
  authMethod: string
  amountRupiah: number
  note: string
  recordedByName: string
  createdAt: string
}

interface WithdrawalRow {
  id: string
  withdrawalNo: string
  fundId: string
  channel: 'KAS_PONDOK' | 'REKENING_BANK'
  amountRupiah: number
  recipientName: string
  note: string
  status: CollectiveWithdrawalStatus
  requestedByUserId: string
  requestedByName: string
  approvedByName: string | null
  completedByName: string | null
  rejectionReason: string | null
  journalId: string | null
  createdAt: string
  disbursedAt: string | null
  completedAt: string | null
}

interface JournalHistoryRow {
  id: string
  referenceType: string
  description: string
  reason: string | null
  amountRupiah: number
  createdByName: string
  createdAt: string
}

interface CollectiveFundDetail {
  fund: {
    id: string
    name: string
    description: string
    targetAmountPerStudentRupiah: number
    targetClassId: string | null
    targetClassName: string
    collectiveBalanceRupiah: number
    advanceBalanceRupiah: number
    pendingWithdrawalRupiah: number
    disbursedTotalRupiah: number
    availableBalanceRupiah: number
    createdByName: string
    createdAt: string
  }
  studentStatuses: StudentStatusRow[]
  contributions: ContributionRow[]
  withdrawals: WithdrawalRow[]
  journalHistory: JournalHistoryRow[]
}

function getWithdrawalBadge(status: CollectiveWithdrawalStatus): string {
  switch (status) {
    case 'MENUNGGU_KEUANGAN':
      return 'MENUNGGU KEUANGAN'
    case 'DICAIRKAN':
      return 'DANA CAIR (DI USTADZ)'
    case 'SELESAI':
      return 'SELESAI (DISERAHKAN KE PANITIA)'
    case 'DITOLAK':
      return 'DITOLAK'
  }
}

export function KegiatanWaPanel({ user }: { user: PublicUser }) {
  const [outbox, setOutbox] = useState<WhatsappOutboxRow[]>([])
  const [funds, setFunds] = useState<CollectiveFundRow[]>([])
  const [classes, setClasses] = useState<ClassOption[]>([])
  const [activeFundId, setActiveFundId] = useState('')
  const [fundDetail, setFundDetail] = useState<CollectiveFundDetail | null>(null)

  // Form buat dompet kegiatan baru (terpisah agar tidak tercampur dengan detail)
  const [showCreateForm, setShowCreateForm] = useState(false)
  const [fundName, setFundName] = useState('')
  const [fundDesc, setFundDesc] = useState('')
  const [fundTargetNominal, setFundTargetNominal] = useState('25000')
  const [fundTargetClassId, setFundTargetClassId] = useState('')

  // Navigasi sub-tab di dalam Detail Dompet Kegiatan
  const [detailTab, setDetailTab] = useState<'iuran' | 'penarikan' | 'pencatatan'>('iuran')
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'UNPAID' | 'PAID'>('ALL')
  const [searchQuery, setSearchQuery] = useState('')

  // Modal PIN Santri via HP Ustadz
  const [pinTargetStudent, setPinTargetStudent] = useState<StudentStatusRow | null>(null)
  const [pinInput, setPinInput] = useState('')
  const [pinPayAmount, setPinPayAmount] = useState('25000')
  const [pinPayNote, setPinPayNote] = useState('')
  const [pinSubmitting, setPinSubmitting] = useState(false)

  // Modal Bayar Tunai untuk santri terpilih
  const [cashTargetStudent, setCashTargetStudent] = useState<StudentStatusRow | null>(null)
  const [cashPayAmount, setCashPayAmount] = useState('25000')
  const [cashPayNote, setCashPayNote] = useState('')

  // Form Subsidi Pondok (non-santri)
  const [showSubsidyForm, setShowSubsidyForm] = useState(false)
  const [subsidySource, setSubsidySource] = useState<'KAS_PONDOK' | 'REKENING_BANK'>('KAS_PONDOK')
  const [subsidyAmount, setSubsidyAmount] = useState('')
  const [subsidyNote, setSubsidyNote] = useState('')

  // Form Penarikan Dana ke Panitia (Ustadz -> Keuangan -> Panitia = SELESAI tanpa SPJ)
  const [wdrChannel, setWdrChannel] = useState<'KAS_PONDOK' | 'REKENING_BANK'>('KAS_PONDOK')
  const [wdrAmount, setWdrAmount] = useState('')
  const [wdrRecipient, setWdrRecipient] = useState('')
  const [wdrNote, setWdrNote] = useState('')
  const [wdrDisburseNow, setWdrDisburseNow] = useState(true)
  const [wdrRejectReasons, setWdrRejectReasons] = useState<Record<string, string>>({})

  // Fallback SPJ jika masih ada saldo Uang Muka lama
  const [spjAmount, setSpjAmount] = useState('')
  const [spjNote, setSpjNote] = useState('')

  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const canManageFunds = user.role === 'ADMIN_KEUANGAN' || user.role === 'STAF_KEUANGAN'
  const canCollectOrWithdraw =
    user.role === 'ADMIN_KEUANGAN' || user.role === 'STAF_KEUANGAN' || user.role === 'WALI_KELAS'
  const canProcessWa =
    user.role === 'ADMIN_KEUANGAN' ||
    user.role === 'STAF_KEUANGAN' ||
    user.role === 'OPERATOR_TEKNIS'

  async function loadSummary(selectFundId?: string) {
    try {
      const [waRes, fundRes] = await Promise.all([
        apiFetch<{ outbox?: WhatsappOutboxRow[] }>('/api/notifications/whatsapp'),
        apiFetch<{ funds?: Partial<CollectiveFundRow>[]; classes?: ClassOption[] }>(
          '/api/collective-funds',
        ),
      ])
      const normalizedOutbox = Array.isArray(waRes.outbox) ? waRes.outbox : []
      const normalizedClasses = Array.isArray(fundRes.classes) ? fundRes.classes : []
      const normalizedFunds: CollectiveFundRow[] = (
        Array.isArray(fundRes.funds) ? fundRes.funds : []
      ).map((f) => ({
        id: f.id ?? '',
        name: f.name ?? '',
        description: f.description ?? '',
        targetAmountPerStudentRupiah: f.targetAmountPerStudentRupiah ?? 0,
        targetClassId: f.targetClassId ?? null,
        targetClassName: f.targetClassName ?? 'Semua Kelas Aktif',
        collectiveBalanceRupiah: f.collectiveBalanceRupiah ?? 0,
        advanceBalanceRupiah: f.advanceBalanceRupiah ?? 0,
        pendingWithdrawalCount: f.pendingWithdrawalCount ?? 0,
        disbursedTotalRupiah: f.disbursedTotalRupiah ?? 0,
        totalTargetStudents: f.totalTargetStudents ?? 0,
        paidCount: f.paidCount ?? 0,
        unpaidCount: f.unpaidCount ?? 0,
        createdByName: f.createdByName ?? '-',
        createdAt: f.createdAt ?? '',
      }))

      setOutbox(normalizedOutbox)
      setFunds(normalizedFunds)
      setClasses(normalizedClasses)

      if (normalizedFunds.length === 0 && canManageFunds) {
        setShowCreateForm(true)
      }

      const nextFundId = selectFundId ?? activeFundId ?? normalizedFunds[0]?.id ?? ''
      if (nextFundId && normalizedFunds.some((f) => f.id === nextFundId)) {
        setActiveFundId(nextFundId)
        await loadDetail(nextFundId)
      } else if (normalizedFunds[0]) {
        setActiveFundId(normalizedFunds[0].id)
        await loadDetail(normalizedFunds[0].id)
      } else {
        setFundDetail(null)
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat antrean WA & dompet kegiatan')
    }
  }

  async function loadDetail(fundId: string) {
    if (!fundId) return
    try {
      const raw = await apiFetch<
        Partial<CollectiveFundDetail> & { fund?: Partial<CollectiveFundDetail['fund']> }
      >(`/api/collective-funds/${fundId}`)

      if (!Array.isArray(raw.withdrawals)) {
        setErr(
          'Respon backend belum menyertakan data penarikan dana kegiatan (withdrawals). Pastikan folder apps/api-core & packages/* sudah disalin lalu restart server api-core.',
        )
      }

      const f: Partial<CollectiveFundDetail['fund']> = raw.fund ?? {}
      const collectiveBalance = f.collectiveBalanceRupiah ?? 0
      const advanceBalance = f.advanceBalanceRupiah ?? 0

      setFundDetail({
        fund: {
          id: f.id ?? fundId,
          name: f.name ?? '',
          description: f.description ?? '',
          targetAmountPerStudentRupiah: f.targetAmountPerStudentRupiah ?? 0,
          targetClassId: f.targetClassId ?? null,
          targetClassName: f.targetClassName ?? 'Semua Kelas Aktif',
          collectiveBalanceRupiah: collectiveBalance,
          advanceBalanceRupiah: advanceBalance,
          pendingWithdrawalRupiah: f.pendingWithdrawalRupiah ?? 0,
          disbursedTotalRupiah: f.disbursedTotalRupiah ?? 0,
          availableBalanceRupiah:
            f.availableBalanceRupiah ?? Math.max(0, collectiveBalance - advanceBalance),
          createdByName: f.createdByName ?? '-',
          createdAt: f.createdAt ?? '',
        },
        studentStatuses: Array.isArray(raw.studentStatuses) ? raw.studentStatuses : [],
        contributions: Array.isArray(raw.contributions) ? raw.contributions : [],
        withdrawals: Array.isArray(raw.withdrawals) ? raw.withdrawals : [],
        journalHistory: Array.isArray(raw.journalHistory) ? raw.journalHistory : [],
      })
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat detail dompet kegiatan')
    }
  }

  useEffect(() => {
    void loadSummary()
  }, [user.id])

  async function handleSelectFund(fundId: string) {
    setActiveFundId(fundId)
    setShowCreateForm(false)
    setPinTargetStudent(null)
    setCashTargetStudent(null)
    await loadDetail(fundId)
  }

  async function handleProcessOutbox() {
    setMsg(null)
    setErr(null)
    try {
      const res = await apiFetch<{ sentCount: number; mode?: string }>(
        '/api/notifications/whatsapp/process',
        {
          method: 'POST',
          body: JSON.stringify({}),
        },
      )
      setMsg(
        res.mode === 'gateway'
          ? `${res.sentCount} pesan antrean WhatsApp wali terkirim via Gateway.`
          : `${res.sentCount} pesan antrean WhatsApp wali berhasil diproses (simulasi terkirim).`,
      )
      await loadSummary()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memproses antrean WhatsApp')
    }
  }

  async function handleQueueDailyRecap() {
    setMsg(null)
    setErr(null)
    try {
      const res = await apiFetch<{ todayWib: string; queuedCount: number }>(
        '/api/notifications/whatsapp/daily-recap',
        {
          method: 'POST',
          body: JSON.stringify({}),
        },
      )
      setMsg(
        res.queuedCount > 0
          ? `Rekap harian (${res.todayWib}) untuk ${res.queuedCount} santri masuk antrean WA wali.`
          : `Tidak ada antrean rekap baru untuk ${res.todayWib} (belum ada transaksi hari ini atau sudah direkap).`,
      )
      await loadSummary()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal membuat rekap harian WhatsApp')
    }
  }

  async function handleCreateFund(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    setErr(null)
    try {
      const res = await apiFetch<{ fund: { id: string; name: string } }>('/api/collective-funds', {
        method: 'POST',
        body: JSON.stringify({
          name: fundName,
          description: fundDesc,
          targetAmountPerStudentRupiah: Number(fundTargetNominal) || 0,
          targetClassId: fundTargetClassId || null,
        }),
      })
      setFundName('')
      setFundDesc('')
      setShowCreateForm(false)
      setDetailTab('iuran')
      setMsg(`Dompet kegiatan "${res.fund.name}" berhasil dibuat. Silakan catat iuran di detail di bawah.`)
      await loadSummary(res.fund.id)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal membuat dompet kolektif')
    }
  }

  function openPinModal(stu: StudentStatusRow) {
    setCashTargetStudent(null)
    setPinTargetStudent(stu)
    setPinInput('')
    const defaultAmt =
      fundDetail && fundDetail.fund.targetAmountPerStudentRupiah > 0
        ? String(fundDetail.fund.targetAmountPerStudentRupiah)
        : '25000'
    setPinPayAmount(defaultAmt)
    setPinPayNote(`Iuran ${fundDetail?.fund.name ?? 'kegiatan'}`)
  }

  function openCashModal(stu: StudentStatusRow) {
    setPinTargetStudent(null)
    setCashTargetStudent(stu)
    const defaultAmt =
      fundDetail && fundDetail.fund.targetAmountPerStudentRupiah > 0
        ? String(fundDetail.fund.targetAmountPerStudentRupiah)
        : '25000'
    setCashPayAmount(defaultAmt)
    setCashPayNote(`Bayar tunai ${fundDetail?.fund.name ?? 'kegiatan'}`)
  }

  async function handleSubmitPinPay(e: React.FormEvent) {
    e.preventDefault()
    if (!activeFundId || !pinTargetStudent) return
    setMsg(null)
    setErr(null)
    setPinSubmitting(true)
    try {
      await apiFetch(`/api/collective-funds/${activeFundId}/pay-with-pin`, {
        method: 'POST',
        body: JSON.stringify({
          studentId: pinTargetStudent.studentId,
          amountRupiah: Number(pinPayAmount),
          pin: pinInput,
          note: pinPayNote.trim() || undefined,
        }),
      })
      setMsg(
        `Iuran ${pinTargetStudent.fullName} sebesar ${formatRupiah(Number(pinPayAmount))} berhasil dibayar via PIN Santri dan masuk pencatatan.`,
      )
      setPinTargetStudent(null)
      setPinInput('')
      await loadSummary(activeFundId)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Pembayaran via PIN gagal')
      setPinInput('')
      await loadDetail(activeFundId)
    } finally {
      setPinSubmitting(false)
    }
  }

  async function handleSubmitCashPay(e: React.FormEvent) {
    e.preventDefault()
    if (!activeFundId || !cashTargetStudent) return
    setMsg(null)
    setErr(null)
    try {
      await apiFetch(`/api/collective-funds/${activeFundId}/contribute`, {
        method: 'POST',
        body: JSON.stringify({
          source: 'KAS_PONDOK',
          studentId: cashTargetStudent.studentId,
          amountRupiah: Number(cashPayAmount),
          note: cashPayNote.trim() || `Bayar tunai ${cashTargetStudent.fullName}`,
        }),
      })
      setMsg(
        `Pembayaran tunai iuran ${cashTargetStudent.fullName} (${formatRupiah(Number(cashPayAmount))}) tercatat.`,
      )
      setCashTargetStudent(null)
      await loadSummary(activeFundId)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mencatat iuran tunai')
    }
  }

  async function handleSubmitSubsidy(e: React.FormEvent) {
    e.preventDefault()
    if (!activeFundId) return
    setMsg(null)
    setErr(null)
    try {
      await apiFetch(`/api/collective-funds/${activeFundId}/contribute`, {
        method: 'POST',
        body: JSON.stringify({
          source: subsidySource,
          amountRupiah: Number(subsidyAmount),
          note: subsidyNote,
        }),
      })
      setSubsidyAmount('')
      setSubsidyNote('')
      setShowSubsidyForm(false)
      setMsg('Dana subsidi / kas umum pondok berhasil ditambahkan ke dompet kegiatan.')
      await loadSummary(activeFundId)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mencatat dana subsidi')
    }
  }

  async function handleRequestWithdrawal(e: React.FormEvent) {
    e.preventDefault()
    if (!activeFundId) return
    setMsg(null)
    setErr(null)
    try {
      const res = await apiFetch<{ withdrawal: WithdrawalRow }>(
        `/api/collective-funds/${activeFundId}/withdrawals`,
        {
          method: 'POST',
          body: JSON.stringify({
            channel: wdrChannel,
            amountRupiah: Number(wdrAmount),
            recipientName: wdrRecipient,
            note: wdrNote,
            disburseImmediately: canManageFunds && wdrDisburseNow,
          }),
        },
      )
      setWdrAmount('')
      setWdrRecipient('')
      setWdrNote('')
      setMsg(
        res.withdrawal.status === 'DICAIRKAN'
          ? `Dana kegiatan ${res.withdrawal.withdrawalNo} sebesar ${formatRupiah(res.withdrawal.amountRupiah)} langsung dicairkan untuk ${res.withdrawal.recipientName}. Setelah uang diberikan ke panitia, klik "Sudah Dikasih ke Panitia (Selesai)".`
          : `Permintaan penarikan ${res.withdrawal.withdrawalNo} (${formatRupiah(res.withdrawal.amountRupiah)}) dikirim ke pihak Keuangan. Pihak Keuangan akan meninjau detail dompet kegiatan ini sebelum mencairkan.`,
      )
      await loadSummary(activeFundId)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengajukan penarikan dana kegiatan')
    }
  }

  async function handleApproveWithdrawal(wid: string) {
    if (!activeFundId) return
    setMsg(null)
    setErr(null)
    try {
      await apiFetch(`/api/collective-funds/${activeFundId}/withdrawals/${wid}/approve`, {
        method: 'POST',
        body: JSON.stringify({}),
      })
      setMsg(
        'Dana kegiatan berhasil dicairkan oleh Keuangan dan saldo dompet berkurang. Silakan Ustadz serahkan ke panitia lalu klik Selesai (tanpa perlu SPJ/struk).',
      )
      await loadSummary(activeFundId)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mencairkan dana kegiatan')
    }
  }

  async function handleCompleteWithdrawal(wid: string) {
    if (!activeFundId) return
    setMsg(null)
    setErr(null)
    try {
      await apiFetch(`/api/collective-funds/${activeFundId}/withdrawals/${wid}/complete`, {
        method: 'POST',
        body: JSON.stringify({}),
      })
      setMsg('Uang sudah diserahkan ke panitia — proses penarikan selesai (tanpa SPJ/struk).')
      await loadSummary(activeFundId)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menyelesaikan serah terima ke panitia')
    }
  }

  async function handleRejectWithdrawal(wid: string) {
    if (!activeFundId) return
    setMsg(null)
    setErr(null)
    const reason = (wdrRejectReasons[wid] ?? '').trim() || 'Ditolak saat verifikasi keuangan'
    try {
      await apiFetch(`/api/collective-funds/${activeFundId}/withdrawals/${wid}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      })
      setMsg('Pengajuan penarikan dana ditolak.')
      await loadSummary(activeFundId)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menolak penarikan')
    }
  }

  async function handleSettleLegacyAdvance(e: React.FormEvent) {
    e.preventDefault()
    if (!activeFundId) return
    setMsg(null)
    setErr(null)
    try {
      await apiFetch(`/api/collective-funds/${activeFundId}/settle`, {
        method: 'POST',
        body: JSON.stringify({
          amountRupiah: Number(spjAmount),
          note: spjNote,
        }),
      })
      setSpjAmount('')
      setSpjNote('')
      setMsg('Penyesuaian panjar lama berhasil diselesaikan.')
      await loadSummary(activeFundId)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menyelesaikan panjar lama')
    }
  }

  const safeOutbox = outbox ?? []
  const safeStudentStatuses = fundDetail?.studentStatuses ?? []
  const safeContributions = fundDetail?.contributions ?? []
  const safeWithdrawals = fundDetail?.withdrawals ?? []
  const safeJournalHistory = fundDetail?.journalHistory ?? []

  const pendingWaCount = safeOutbox.filter((o) => o.status === 'TERJADWAL').length
  const filteredStatuses = safeStudentStatuses.filter((s) => {
    if (statusFilter === 'PAID' && !s.paid) return false
    if (statusFilter === 'UNPAID' && s.paid) return false
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase()
      if (
        !s.fullName.toLowerCase().includes(q) &&
        !s.nis.toLowerCase().includes(q) &&
        !s.className.toLowerCase().includes(q)
      ) {
        return false
      }
    }
    return true
  })

  const totalStudents = safeStudentStatuses.length
  const paidStudentsCount = safeStudentStatuses.filter((s) => s.paid).length
  const unpaidStudentsCount = Math.max(0, totalStudents - paidStudentsCount)
  const pendingWithdrawalsCount = safeWithdrawals.filter(
    (w) => w.status === 'MENUNGGU_KEUANGAN',
  ).length

  return (
    <div className="space-y-6">
      {msg && <div className="border border-black bg-neutral-100 p-3 text-sm">{msg}</div>}
      {err && <div className="border border-black bg-neutral-100 p-3 text-sm font-bold">{err}</div>}

      {/* 1. Antrean Notifikasi WhatsApp Wali Santri */}
      <section className="border border-black p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black pb-2">
          <div>
            <h2 className="text-sm font-bold uppercase">
              Antrean Notifikasi WhatsApp Wali ({outbox.length} pesan · {pendingWaCount} Menunggu)
            </h2>
            <p className="text-xs">
              Otomatis antre saat Top-Up masuk, Transaksi Besar, Pembayaran Iuran, atau Aktivasi
              PIN/Biometrik.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {canProcessWa && (
              <button
                type="button"
                onClick={handleQueueDailyRecap}
                className="border border-black bg-white px-3 py-1.5 text-xs font-bold hover:bg-neutral-200"
              >
                Buat Rekap Harian WA
              </button>
            )}
            {canProcessWa && pendingWaCount > 0 && (
              <button
                type="button"
                onClick={handleProcessOutbox}
                className="border border-black bg-black px-3 py-1.5 text-xs font-bold text-white"
              >
                Kirim Antrean ({pendingWaCount})
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadSummary()}
              className="border border-black bg-white px-3 py-1.5 text-xs font-bold hover:bg-neutral-200"
            >
              Segarkan
            </button>
          </div>
        </div>

        <div className="max-h-60 overflow-y-auto">
          <table className="w-full border-collapse border border-black text-xs">
            <thead>
              <tr className="border-b border-black bg-neutral-100">
                <th className="border-r border-black p-2 text-left">Waktu</th>
                <th className="border-r border-black p-2 text-left">Santri & Wali</th>
                <th className="border-r border-black p-2 text-left">Pemicu</th>
                <th className="border-r border-black p-2 text-left">Isi Pesan WhatsApp</th>
                <th className="p-2 text-left">Status</th>
              </tr>
            </thead>
            <tbody>
              {outbox.length === 0 && (
                <tr>
                  <td colSpan={5} className="p-3 text-center">
                    Belum ada pesan WhatsApp terjadwal.
                  </td>
                </tr>
              )}
              {outbox.map((o) => (
                <tr key={o.id} className="border-b border-black">
                  <td className="border-r border-black p-2 font-mono">{formatWib(o.createdAt)}</td>
                  <td className="border-r border-black p-2">
                    <strong>{o.studentName}</strong> ({o.className})
                    <div className="font-mono text-[11px]">
                      Wali: {o.guardianName} ({o.whatsappNumber})
                    </div>
                  </td>
                  <td className="border-r border-black p-2 font-mono">{o.eventType}</td>
                  <td className="border-r border-black p-2">{o.messageText}</td>
                  <td className="p-2 font-mono font-bold">
                    {o.status}
                    {o.sentAt && (
                      <div className="font-normal text-[10px]">{formatWib(o.sentAt)}</div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 2. Dompet Kegiatan Santri (Terpisah: Daftar/Buat vs Detail Lengkap) */}
      <section className="border border-black p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black pb-2">
          <div>
            <h3 className="text-sm font-bold uppercase">
              Dompet Kegiatan & Iuran Santri ({funds.length})
            </h3>
            <p className="text-xs">
              Kelola iuran santri (bayar via PIN di HP Ustadz atau tunai) hingga pencairan dana
              ke panitia melalui Keuangan (selesai begitu uang diserahkan ke panitia, tanpa SPJ).
            </p>
          </div>
          {canManageFunds && (
            <button
              type="button"
              onClick={() => setShowCreateForm((v) => !v)}
              className="border border-black bg-black px-3 py-1.5 text-xs font-bold text-white"
            >
              {showCreateForm ? 'Tutup Form Buat Dompet' : '+ Buat Dompet Kegiatan Baru'}
            </button>
          )}
        </div>

        {/* Form Buat Dompet Kegiatan Baru */}
        {canManageFunds && showCreateForm && (
          <form onSubmit={handleCreateFund} className="border-2 border-black bg-neutral-100 p-4 space-y-3 text-xs">
            <div className="font-bold uppercase">Buat Dompet Kegiatan Baru</div>
            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <label className="block font-bold uppercase">Nama Kegiatan</label>
                <input
                  type="text"
                  required
                  placeholder="Misal: Rihlah Kelas 7A / Beli Kitab"
                  value={fundName}
                  onChange={(e) => setFundName(e.target.value)}
                  className="mt-1 w-full border border-black bg-white px-2 py-1.5"
                />
              </div>
              <div>
                <label className="block font-bold uppercase">Tujuan / Keperluan Dana</label>
                <input
                  type="text"
                  required
                  placeholder="Misal: Sewa bus & makan siang kegiatan rihlah"
                  value={fundDesc}
                  onChange={(e) => setFundDesc(e.target.value)}
                  className="mt-1 w-full border border-black bg-white px-2 py-1.5"
                />
              </div>
              <div>
                <label className="block font-bold uppercase">Target Iuran per Santri (Rp)</label>
                <input
                  type="number"
                  min={0}
                  step={500}
                  placeholder="Misal: 25000 (0 jika bebas)"
                  value={fundTargetNominal}
                  onChange={(e) => setFundTargetNominal(e.target.value)}
                  className="mt-1 w-full border border-black bg-white px-2 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block font-bold uppercase">Kelas Sasaran</label>
                <select
                  value={fundTargetClassId}
                  onChange={(e) => setFundTargetClassId(e.target.value)}
                  className="mt-1 w-full border border-black bg-white px-2 py-1.5"
                >
                  <option value="">Semua Kelas Aktif</option>
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="submit"
                className="border border-black bg-black px-4 py-1.5 font-bold text-white"
              >
                Simpan & Buka Detail Dompet
              </button>
              {funds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowCreateForm(false)}
                  className="border border-black bg-white px-3 py-1.5 font-bold"
                >
                  Batal
                </button>
              )}
            </div>
          </form>
        )}

        {/* Daftar Kartu Dompet Kegiatan */}
        <div className="grid gap-3 md:grid-cols-3">
          {funds.length === 0 && (
            <p className="text-xs">
              Belum ada dompet kegiatan. Klik <strong>+ Buat Dompet Kegiatan Baru</strong> di atas.
            </p>
          )}
          {funds.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => void handleSelectFund(f.id)}
              className={`text-left border p-3 text-xs space-y-1.5 ${
                activeFundId === f.id
                  ? 'border-2 border-black bg-neutral-100'
                  : 'border-black bg-white hover:bg-neutral-100'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <strong className="uppercase">{f.name}</strong>
                <span className="border border-black px-1.5 py-0.5 font-mono text-[10px]">
                  {f.targetClassName}
                </span>
              </div>
              <div className="text-[11px]">{f.description}</div>
              <div className="border-t border-black pt-1 flex justify-between">
                <span>Sudah Bayar:</span>
                <strong className="font-mono">
                  {f.paidCount} / {f.totalTargetStudents} santri
                </strong>
              </div>
              <div className="flex justify-between">
                <span>Sisa Saldo Dompet:</span>
                <strong className="font-mono">{formatRupiah(f.collectiveBalanceRupiah)}</strong>
              </div>
                <div className="flex justify-between text-[11px]">
                <span>Sudah Dicairkan ke Panitia:</span>
                <span className="font-mono">{formatRupiah(f.disbursedTotalRupiah ?? 0)}</span>
              </div>
              {(f.pendingWithdrawalCount ?? 0) > 0 && (
                <div className="border border-black bg-black px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                  {f.pendingWithdrawalCount} pengajuan penarikan menunggu Keuangan
                </div>
              )}
            </button>
          ))}
        </div>

        {/* Detail Dompet Kegiatan Terpilih */}
        {fundDetail && (
          <div className="border-2 border-black p-4 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-black pb-3">
              <div className="space-y-1">
                <div className="text-xs font-mono uppercase">DETAIL DOMPET KEGIATAN</div>
                <h4 className="text-base font-bold uppercase">{fundDetail.fund.name}</h4>
                <p className="text-xs">
                  <strong>Keperluan:</strong> {fundDetail.fund.description} ·{' '}
                  <strong>Sasaran:</strong> {fundDetail.fund.targetClassName} ·{' '}
                  <strong>Target/Santri:</strong>{' '}
                  {fundDetail.fund.targetAmountPerStudentRupiah > 0
                    ? formatRupiah(fundDetail.fund.targetAmountPerStudentRupiah)
                    : 'Fleksibel'}
                </p>
              </div>
              <div className="grid grid-cols-3 gap-2 text-xs font-mono">
                <div className="border border-black p-2">
                  <div className="text-[10px] uppercase">Sisa Saldo Dompet</div>
                  <strong>{formatRupiah(fundDetail.fund.collectiveBalanceRupiah ?? 0)}</strong>
                </div>
                <div className="border border-black p-2">
                  <div className="text-[10px] uppercase">Sudah Dicairkan</div>
                  <strong>{formatRupiah(fundDetail.fund.disbursedTotalRupiah ?? 0)}</strong>
                </div>
                <div className="border border-black p-2">
                  <div className="text-[10px] uppercase">Siap Ditarik</div>
                  <strong>{formatRupiah(fundDetail.fund.availableBalanceRupiah ?? 0)}</strong>
                </div>
              </div>
            </div>

            {/* Sub-tab Navigasi Detail */}
            <div className="flex flex-wrap gap-2 text-xs">
              <button
                type="button"
                onClick={() => setDetailTab('iuran')}
                className={`border border-black px-3 py-1.5 font-bold ${
                  detailTab === 'iuran' ? 'bg-black text-white' : 'bg-white hover:bg-neutral-200'
                }`}
              >
                1. Status Santri & Bayar ({paidStudentsCount}/{totalStudents})
              </button>
              <button
                type="button"
                onClick={() => setDetailTab('penarikan')}
                className={`border border-black px-3 py-1.5 font-bold ${
                  detailTab === 'penarikan' ? 'bg-black text-white' : 'bg-white hover:bg-neutral-200'
                }`}
              >
                2. Tarik Dana ke Panitia ({safeWithdrawals.length}
                {pendingWithdrawalsCount > 0 ? ` · ${pendingWithdrawalsCount} Menunggu` : ''})
              </button>
              <button
                type="button"
                onClick={() => setDetailTab('pencatatan')}
                className={`border border-black px-3 py-1.5 font-bold ${
                  detailTab === 'pencatatan'
                    ? 'bg-black text-white'
                    : 'bg-white hover:bg-neutral-200'
                }`}
              >
                3. Rincian Pencatatan ({safeContributions.length})
              </button>
            </div>

            {/* SUB-TAB 1: STATUS SANTRI & BAYAR VIA PIN (HP USTADZ) */}
            {detailTab === 'iuran' && (
              <div className="space-y-4">
                {pinTargetStudent && (
                  <form
                    onSubmit={handleSubmitPinPay}
                    className="border-2 border-black bg-neutral-100 p-4 space-y-3 text-xs"
                  >
                    <div className="flex items-start justify-between border-b border-black pb-2">
                      <div>
                        <div className="font-bold uppercase">
                          Bayar Iuran via PIN Santri (HP Ustadz)
                        </div>
                        <div>
                          Santri: <strong>{pinTargetStudent.fullName}</strong> (
                          {pinTargetStudent.className} · {pinTargetStudent.nis}) · Saldo Dompet:{' '}
                          <strong className="font-mono">
                            {formatRupiah(pinTargetStudent.walletBalanceRupiah)}
                          </strong>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setPinTargetStudent(null)
                          setPinInput('')
                        }}
                        className="border border-black bg-white px-2 py-1 font-bold"
                      >
                        Batal
                      </button>
                    </div>

                    <div className="grid gap-4 md:grid-cols-2">
                      <div className="space-y-2">
                        <div>
                          <label className="block font-bold uppercase">Nominal Iuran (Rp)</label>
                          <input
                            type="number"
                            min={500}
                            required
                            value={pinPayAmount}
                            onChange={(e) => setPinPayAmount(e.target.value)}
                            className="mt-1 w-full border border-black bg-white px-2 py-1.5 font-mono"
                          />
                        </div>
                        <div>
                          <label className="block font-bold uppercase">Keterangan</label>
                          <input
                            type="text"
                            value={pinPayNote}
                            onChange={(e) => setPinPayNote(e.target.value)}
                            className="mt-1 w-full border border-black bg-white px-2 py-1.5"
                          />
                        </div>
                        <div>
                          <label className="block font-bold uppercase">
                            PIN Rahasia Santri (4 Digit — serahkan HP ke santri untuk ketik PIN)
                          </label>
                          <input
                            type="password"
                            inputMode="numeric"
                            maxLength={4}
                            required
                            value={pinInput}
                            onChange={(e) =>
                              setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))
                            }
                            placeholder="••••"
                            className="mt-1 w-full border-2 border-black bg-white px-3 py-2 text-center font-mono text-lg tracking-[0.5em]"
                          />
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="font-bold uppercase">Keypad Sentuh HP Ustadz</div>
                        <div className="grid grid-cols-3 gap-1.5">
                          {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '←'].map(
                            (key) => (
                              <button
                                key={key}
                                type="button"
                                onClick={() => {
                                  if (key === 'C') setPinInput('')
                                  else if (key === '←') setPinInput((p) => p.slice(0, -1))
                                  else if (pinInput.length < 4) setPinInput((p) => p + key)
                                }}
                                className="border border-black bg-white py-2.5 font-mono text-sm font-bold hover:bg-neutral-200"
                              >
                                {key}
                              </button>
                            ),
                          )}
                        </div>
                        <button
                          type="submit"
                          disabled={pinSubmitting || pinInput.length !== 4}
                          className="w-full border border-black bg-black py-2.5 font-bold text-white disabled:opacity-50"
                        >
                          {pinSubmitting
                            ? 'Memproses Pembayaran...'
                            : 'Konfirmasi & Potong Saldo Santri'}
                        </button>
                      </div>
                    </div>
                  </form>
                )}

                {cashTargetStudent && (
                  <form
                    onSubmit={handleSubmitCashPay}
                    className="border-2 border-black bg-neutral-100 p-3 space-y-2 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <strong>Catat Bayar Tunai:</strong> {cashTargetStudent.fullName} (
                        {cashTargetStudent.className})
                      </div>
                      <button
                        type="button"
                        onClick={() => setCashTargetStudent(null)}
                        className="border border-black bg-white px-2 py-0.5 font-bold"
                      >
                        Batal
                      </button>
                    </div>
                    <div className="grid gap-2 md:grid-cols-3">
                      <input
                        type="number"
                        min={500}
                        required
                        value={cashPayAmount}
                        onChange={(e) => setCashPayAmount(e.target.value)}
                        placeholder="Nominal (Rp)"
                        className="border border-black bg-white px-2 py-1.5 font-mono"
                      />
                      <input
                        type="text"
                        required
                        value={cashPayNote}
                        onChange={(e) => setCashPayNote(e.target.value)}
                        placeholder="Keterangan"
                        className="border border-black bg-white px-2 py-1.5"
                      />
                      <button
                        type="submit"
                        className="border border-black bg-black px-3 py-1.5 font-bold text-white"
                      >
                        Simpan Iuran Tunai
                      </button>
                    </div>
                  </form>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setStatusFilter('ALL')}
                      className={`border border-black px-2.5 py-1 font-bold ${
                        statusFilter === 'ALL' ? 'bg-black text-white' : 'bg-white'
                      }`}
                    >
                      Semua ({totalStudents})
                    </button>
                    <button
                      type="button"
                      onClick={() => setStatusFilter('UNPAID')}
                      className={`border border-black px-2.5 py-1 font-bold ${
                        statusFilter === 'UNPAID' ? 'bg-black text-white' : 'bg-white'
                      }`}
                    >
                      Belum Bayar ({unpaidStudentsCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => setStatusFilter('PAID')}
                      className={`border border-black px-2.5 py-1 font-bold ${
                        statusFilter === 'PAID' ? 'bg-black text-white' : 'bg-white'
                      }`}
                    >
                      Sudah Bayar ({paidStudentsCount})
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Cari nama / NIS / kelas..."
                      className="border border-black px-2 py-1"
                    />
                    {canManageFunds && (
                      <button
                        type="button"
                        onClick={() => setShowSubsidyForm((v) => !v)}
                        className="border border-black bg-white px-2.5 py-1 font-bold hover:bg-neutral-200"
                      >
                        {showSubsidyForm ? 'Tutup Subsidi' : '+ Dana Subsidi Pondok'}
                      </button>
                    )}
                  </div>
                </div>

                {canManageFunds && showSubsidyForm && (
                  <form
                    onSubmit={handleSubmitSubsidy}
                    className="border border-black bg-neutral-100 p-3 grid gap-2 md:grid-cols-4 text-xs"
                  >
                    <select
                      value={subsidySource}
                      onChange={(e) =>
                        setSubsidySource(e.target.value as 'KAS_PONDOK' | 'REKENING_BANK')
                      }
                      className="border border-black bg-white px-2 py-1"
                    >
                      <option value="KAS_PONDOK">Subsidi dari Kas Tunai Pondok</option>
                      <option value="REKENING_BANK">Subsidi dari Rekening Bank</option>
                    </select>
                    <input
                      type="number"
                      min={500}
                      required
                      placeholder="Nominal Subsidi (Rp)"
                      value={subsidyAmount}
                      onChange={(e) => setSubsidyAmount(e.target.value)}
                      className="border border-black bg-white px-2 py-1 font-mono"
                    />
                    <input
                      type="text"
                      required
                      placeholder="Keterangan subsidi pondok"
                      value={subsidyNote}
                      onChange={(e) => setSubsidyNote(e.target.value)}
                      className="border border-black bg-white px-2 py-1"
                    />
                    <button
                      type="submit"
                      className="border border-black bg-black px-3 py-1 font-bold text-white"
                    >
                      Catat Subsidi
                    </button>
                  </form>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full border-collapse border border-black text-xs">
                    <thead>
                      <tr className="border-b border-black bg-neutral-100">
                        <th className="border-r border-black p-2 text-left">Santri & Kelas</th>
                        <th className="border-r border-black p-2 text-right">Saldo Dompet</th>
                        <th className="border-r border-black p-2 text-left">Status PIN</th>
                        <th className="border-r border-black p-2 text-left">Status Iuran</th>
                        <th className="p-2 text-left">Aksi Pembayaran</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredStatuses.length === 0 && (
                        <tr>
                          <td colSpan={5} className="p-3 text-center">
                            Tidak ada data santri yang cocok dengan filter ini.
                          </td>
                        </tr>
                      )}
                      {filteredStatuses.map((s) => (
                        <tr key={s.studentId} className="border-b border-black">
                          <td className="border-r border-black p-2">
                            <strong>{s.fullName}</strong>
                            <div className="font-mono text-[11px]">
                              {s.className} · NIS {s.nis}
                            </div>
                          </td>
                          <td className="border-r border-black p-2 text-right font-mono">
                            {formatRupiah(s.walletBalanceRupiah)}
                          </td>
                          <td className="border-r border-black p-2 font-mono text-[11px]">
                            {s.pinStatus}
                          </td>
                          <td className="border-r border-black p-2">
                            {s.paid ? (
                              <div>
                                <span className="border border-black bg-black px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                                  SUDAH BAYAR
                                </span>
                                <div className="font-mono text-[11px] mt-0.5">
                                  {formatRupiah(s.totalPaidRupiah)} ({s.lastAuthMethod ?? '-'})
                                </div>
                              </div>
                            ) : (
                              <span className="border border-black bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold">
                                BELUM BAYAR
                              </span>
                            )}
                          </td>
                          <td className="p-2">
                            {canCollectOrWithdraw ? (
                              <div className="flex flex-wrap gap-1.5">
                                <button
                                  type="button"
                                  disabled={s.pinStatus !== 'AKTIF'}
                                  onClick={() => openPinModal(s)}
                                  title={
                                    s.pinStatus !== 'AKTIF'
                                      ? 'Aktifkan PIN santri dulu di menu PIN & Biometrik'
                                      : 'Bayar dengan mengetik PIN santri di HP Ustadz'
                                  }
                                  className="border border-black bg-black px-2 py-1 text-[11px] font-bold text-white disabled:opacity-40"
                                >
                                  Bayar via PIN
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openCashModal(s)}
                                  className="border border-black bg-white px-2 py-1 text-[11px] font-bold hover:bg-neutral-200"
                                >
                                  Bayar Tunai
                                </button>
                              </div>
                            ) : (
                              <span className="text-[11px]">Mode pantau</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* SUB-TAB 2: PENARIKAN DANA KE PANITIA (USTADZ -> KEUANGAN -> PANITIA = SELESAI TANPA SPJ) */}
            {detailTab === 'penarikan' && (
              <div className="space-y-4 text-xs">
                <div className="border border-black bg-neutral-100 p-3 space-y-1">
                  <div className="font-bold uppercase">
                    Alur Penarikan Dana Kegiatan (Tanpa Ribet Struk / SPJ)
                  </div>
                  <p>
                    1. Panitia datang ke Ustadz untuk minta dana kegiatan →{' '}
                    <strong>Ustadz mengajukan penarikan</strong> yang merujuk ke dompet iuran ini.
                    <br />
                    2. <strong>Pihak Keuangan mengecek detail dompet iuran</strong> di halaman ini
                    lalu mengklik <strong>Setujui & Cairkan</strong> sesuai jumlahnya.
                    <br />
                    3. Ustadz menyerahkan uangnya langsung ke panitia dan klik{' '}
                    <strong>Sudah Dikasih ke Panitia (Selesai)</strong> — proses selesai di sini
                    tanpa perlu upload struk belanja atau mengisi SPJ.
                  </p>
                </div>

                {canCollectOrWithdraw && (
                  <form
                    onSubmit={handleRequestWithdrawal}
                    className="border border-black p-3 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-bold uppercase">
                        Ajukan Penarikan Dana dari "{fundDetail.fund.name}"
                      </div>
                      <button
                        type="button"
                        disabled={(fundDetail.fund.availableBalanceRupiah ?? 0) < 1000}
                        onClick={() =>
                          setWdrAmount(String(fundDetail.fund.availableBalanceRupiah ?? 0))
                        }
                        className="border border-black bg-white px-2 py-0.5 font-mono text-[11px] font-bold hover:bg-neutral-200 disabled:opacity-40"
                      >
                        Tarik Semua ({formatRupiah(fundDetail.fund.availableBalanceRupiah ?? 0)})
                      </button>
                    </div>
                    <div className="grid gap-2 md:grid-cols-4">
                      <div>
                        <label className="block font-bold uppercase">Jalur Pencairan</label>
                        <select
                          value={wdrChannel}
                          onChange={(e) =>
                            setWdrChannel(e.target.value as 'KAS_PONDOK' | 'REKENING_BANK')
                          }
                          className="mt-1 w-full border border-black bg-white px-2 py-1.5"
                        >
                          <option value="KAS_PONDOK">Kas Tunai Loket Pondok</option>
                          <option value="REKENING_BANK">Transfer Rekening Bank</option>
                        </select>
                      </div>
                      <div>
                        <label className="block font-bold uppercase">Nominal Tarik (Rp)</label>
                        <input
                          type="number"
                          min={1000}
                          required
                          placeholder="Misal: 100000"
                          value={wdrAmount}
                          onChange={(e) => setWdrAmount(e.target.value)}
                          className="mt-1 w-full border border-black px-2 py-1.5 font-mono"
                        />
                      </div>
                      <div>
                        <label className="block font-bold uppercase">Nama Panitia / Penerima</label>
                        <input
                          type="text"
                          required
                          placeholder="Misal: Panitia Rihlah (Ahmad)"
                          value={wdrRecipient}
                          onChange={(e) => setWdrRecipient(e.target.value)}
                          className="mt-1 w-full border border-black px-2 py-1.5"
                        />
                      </div>
                      <div>
                        <label className="block font-bold uppercase">Keperluan Singkat</label>
                        <input
                          type="text"
                          required
                          placeholder="Misal: Beli bahan & konsumsi"
                          value={wdrNote}
                          onChange={(e) => setWdrNote(e.target.value)}
                          className="mt-1 w-full border border-black px-2 py-1.5"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {canManageFunds ? (
                        <label className="flex items-center gap-2 font-bold">
                          <input
                            type="checkbox"
                            checked={wdrDisburseNow}
                            onChange={(e) => setWdrDisburseNow(e.target.checked)}
                          />
                          Langsung setujui & cairkan sekarang (Keuangan di tempat)
                        </label>
                      ) : (
                        <span className="text-[11px]">
                          Setelah dikirim, pihak Keuangan akan melihat detail dompet ini &
                          mencairkannya.
                        </span>
                      )}
                      <button
                        type="submit"
                        disabled={(fundDetail.fund.availableBalanceRupiah ?? 0) < 1000}
                        className="border border-black bg-black px-4 py-1.5 font-bold text-white disabled:opacity-40"
                      >
                        {canManageFunds && wdrDisburseNow
                          ? 'Cairkan Dana ke Ustadz/Panitia'
                          : 'Kirim Permintaan ke Keuangan'}
                      </button>
                    </div>
                  </form>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full border-collapse border border-black">
                    <thead>
                      <tr className="border-b border-black bg-neutral-100">
                        <th className="border-r border-black p-2 text-left">No. & Waktu</th>
                        <th className="border-r border-black p-2 text-left">Penerima & Keperluan</th>
                        <th className="border-r border-black p-2 text-right">Nominal</th>
                        <th className="border-r border-black p-2 text-left">Pengaju & Keuangan</th>
                        <th className="border-r border-black p-2 text-left">Status</th>
                        <th className="p-2 text-left">Aksi</th>
                      </tr>
                    </thead>
                    <tbody>
                      {safeWithdrawals.length === 0 && (
                        <tr>
                          <td colSpan={6} className="p-3 text-center">
                            Belum ada penarikan dana untuk kegiatan ini.
                          </td>
                        </tr>
                      )}
                      {safeWithdrawals.map((w) => (
                        <tr key={w.id} className="border-b border-black">
                          <td className="border-r border-black p-2 font-mono">
                            <div className="font-bold">{w.withdrawalNo}</div>
                            <div className="text-[11px]">{formatWib(w.createdAt)}</div>
                          </td>
                          <td className="border-r border-black p-2">
                            <strong>{w.recipientName}</strong>
                            <div>{w.note}</div>
                            <div className="font-mono text-[11px]">
                              {w.channel === 'KAS_PONDOK' ? 'Kas Tunai' : 'Transfer Bank'}
                            </div>
                          </td>
                          <td className="border-r border-black p-2 text-right font-mono font-bold">
                            {formatRupiah(w.amountRupiah)}
                          </td>
                          <td className="border-r border-black p-2 text-[11px]">
                            <div>Pengaju: {w.requestedByName}</div>
                            {w.approvedByName && <div>Keuangan: {w.approvedByName}</div>}
                            {w.completedByName && <div>Diserahkan oleh: {w.completedByName}</div>}
                          </td>
                          <td className="border-r border-black p-2 font-mono font-bold">
                            {getWithdrawalBadge(w.status)}
                            {w.rejectionReason && (
                              <div className="font-sans font-normal text-[11px]">
                                {w.rejectionReason}
                              </div>
                            )}
                          </td>
                          <td className="p-2">
                            {w.status === 'MENUNGGU_KEUANGAN' && canManageFunds && (
                              <div className="space-y-1">
                                <div className="flex gap-1">
                                  <button
                                    type="button"
                                    onClick={() => void handleApproveWithdrawal(w.id)}
                                    className="border border-black bg-black px-2 py-1 text-[11px] font-bold text-white"
                                  >
                                    Setujui & Cairkan
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleRejectWithdrawal(w.id)}
                                    className="border border-black px-2 py-1 text-[11px] font-bold"
                                  >
                                    Tolak
                                  </button>
                                </div>
                                <input
                                  type="text"
                                  placeholder="Alasan tolak (jika ditolak)"
                                  value={wdrRejectReasons[w.id] ?? ''}
                                  onChange={(e) =>
                                    setWdrRejectReasons((prev) => ({
                                      ...prev,
                                      [w.id]: e.target.value,
                                    }))
                                  }
                                  className="w-full border border-black px-1.5 py-0.5 text-[11px]"
                                />
                              </div>
                            )}
                            {w.status === 'DICAIRKAN' && canCollectOrWithdraw && (
                              <button
                                type="button"
                                onClick={() => void handleCompleteWithdrawal(w.id)}
                                className="border border-black bg-black px-2 py-1 text-[11px] font-bold text-white"
                              >
                                Sudah Dikasih ke Panitia (Selesai)
                              </button>
                            )}
                            {w.status === 'SELESAI' && w.completedAt && (
                              <span className="font-mono text-[11px]">
                                Selesai {formatWib(w.completedAt)}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Hanya tampil jika masih ada saldo Uang Muka/Panjar dari versi sebelumnya */}
                {canManageFunds && fundDetail.fund.advanceBalanceRupiah > 0 && (
                  <form
                    onSubmit={handleSettleLegacyAdvance}
                    className="border border-black bg-neutral-100 p-3 space-y-2"
                  >
                    <div className="font-bold uppercase">
                      Tutup Saldo Panjar Lama ({formatRupiah(fundDetail.fund.advanceBalanceRupiah)})
                    </div>
                    <div className="grid gap-2 md:grid-cols-3">
                      <input
                        type="number"
                        min={1000}
                        required
                        placeholder="Nominal (Rp)"
                        value={spjAmount}
                        onChange={(e) => setSpjAmount(e.target.value)}
                        className="border border-black bg-white px-2 py-1 font-mono"
                      />
                      <input
                        type="text"
                        required
                        placeholder="Catatan penutupan panjar"
                        value={spjNote}
                        onChange={(e) => setSpjNote(e.target.value)}
                        className="border border-black bg-white px-2 py-1"
                      />
                      <button
                        type="submit"
                        className="border border-black bg-black px-3 py-1 font-bold text-white"
                      >
                        Tutup Panjar Lama
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {/* SUB-TAB 3: RINCIAN PENCATATAN TRANSAKSI */}
            {detailTab === 'pencatatan' && (
              <div className="space-y-4 text-xs">
                <div>
                  <div className="font-bold uppercase mb-1">
                    Rincian Setoran Santri & Subsidi ({safeContributions.length})
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse border border-black">
                      <thead>
                        <tr className="border-b border-black bg-neutral-100">
                          <th className="border-r border-black p-2 text-left">Waktu</th>
                          <th className="border-r border-black p-2 text-left">Santri / Sumber</th>
                          <th className="border-r border-black p-2 text-left">Metode</th>
                          <th className="border-r border-black p-2 text-right">Nominal</th>
                          <th className="border-r border-black p-2 text-left">Keterangan</th>
                          <th className="p-2 text-left">Dicatat Oleh</th>
                        </tr>
                      </thead>
                      <tbody>
                        {safeContributions.length === 0 && (
                          <tr>
                            <td colSpan={6} className="p-3 text-center">
                              Belum ada setoran tercatat pada dompet kegiatan ini.
                            </td>
                          </tr>
                        )}
                        {safeContributions.map((c) => (
                          <tr key={c.id} className="border-b border-black">
                            <td className="border-r border-black p-2 font-mono">
                              {formatWib(c.createdAt)}
                            </td>
                            <td className="border-r border-black p-2">
                              {c.studentName ? (
                                <>
                                  <strong>{c.studentName}</strong> ({c.className})
                                </>
                              ) : (
                                <span className="font-mono">{c.source}</span>
                              )}
                            </td>
                            <td className="border-r border-black p-2 font-mono">{c.authMethod}</td>
                            <td className="border-r border-black p-2 text-right font-mono font-bold">
                              {formatRupiah(c.amountRupiah)}
                            </td>
                            <td className="border-r border-black p-2">{c.note}</td>
                            <td className="p-2">{c.recordedByName}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div>
                  <div className="font-bold uppercase mb-1">
                    Buku Besar Jurnal Kegiatan ({safeJournalHistory.length})
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse border border-black">
                      <thead>
                        <tr className="border-b border-black bg-neutral-100">
                          <th className="border-r border-black p-2 text-left">Waktu</th>
                          <th className="border-r border-black p-2 text-left">Jenis Jurnal</th>
                          <th className="border-r border-black p-2 text-left">Deskripsi</th>
                          <th className="border-r border-black p-2 text-right">Nominal</th>
                          <th className="p-2 text-left">Petugas</th>
                        </tr>
                      </thead>
                      <tbody>
                        {safeJournalHistory.length === 0 && (
                          <tr>
                            <td colSpan={5} className="p-3 text-center">
                              Belum ada posting jurnal untuk kegiatan ini.
                            </td>
                          </tr>
                        )}
                        {safeJournalHistory.map((j) => (
                          <tr key={j.id} className="border-b border-black">
                            <td className="border-r border-black p-2 font-mono">
                              {formatWib(j.createdAt)}
                            </td>
                            <td className="border-r border-black p-2 font-mono">
                              {j.referenceType}
                            </td>
                            <td className="border-r border-black p-2">
                              {j.description}
                              {j.reason && <div className="text-[11px]">{j.reason}</div>}
                            </td>
                            <td className="border-r border-black p-2 text-right font-mono font-bold">
                              {formatRupiah(j.amountRupiah)}
                            </td>
                            <td className="p-2">{j.createdByName}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  )
}
