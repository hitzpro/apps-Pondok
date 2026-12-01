import type {
  BillCategory,
  BillPaymentChannel,
  BillStatus,
  BiometricMethod,
  BiometricStatus,
  ClassGender,
  CollectiveWithdrawalStatus,
  JournalDirection,
  LedgerAccountType,
  PinResetStatus,
  Role,
  SettlementChannel,
  SettlementPickupSchedule,
  SettlementStatus,
  StudentStatus,
  TerminalStatus,
  TopupStatus,
  TopupType,
  UmkmCategory,
  UmkmTxStatus,
  WhatsappOutboxStatus,
} from '@pondok/shared'

export interface UserRecord {
  id: string
  username: string
  fullName: string
  role: Role
  passwordHash: string
  totpSecret: string | null
  totpEnabled: boolean
  assignedClassIds: string[]
  guardianId?: string | null
  isActive: boolean
  failedLoginAttempts: number
  lockedUntil: string | null
  createdAt: string
}

export interface SessionRecord {
  id: string
  userId: string
  tokenHash: string
  expiresAt: string
  createdAt: string
}

export interface AcademicYearRecord {
  id: string
  name: string
  isActive: boolean
  createdAt: string
}

export interface ClassRecord {
  id: string
  academicYearId: string
  name: string
  level: string
  gender: ClassGender
  waliKelasUserId: string | null
  createdAt: string
}

export interface GuardianRecord {
  id: string
  fullName: string
  whatsappNumber: string
  whatsappVerified: boolean
  createdAt: string
}

export interface StudentRecord {
  id: string
  nis: string
  fullName: string
  classId: string
  absenNo: number
  photoUrl: string
  guardianId: string
  status: StudentStatus
  dailyLimitRupiah: bigint
  vaNumber: string
  ledgerAccountId: string
  createdAt: string
}

export interface UmkmRecord {
  id: string
  name: string
  category: UmkmCategory
  userId: string
  settlementRule: string
  ledgerAccountId: string
  createdAt: string
}

export interface LedgerAccountRecord {
  id: string
  type: LedgerAccountType
  ownerId: string
  label: string
  balanceRupiah: bigint
  createdAt: string
}

export interface LedgerJournalRecord {
  readonly id: string
  readonly idempotencyKey: string
  readonly referenceType: string
  readonly referenceId: string
  readonly description: string
  readonly reason: string | null
  readonly createdByUserId: string
  readonly approvedByUserId: string | null
  readonly reversalOfJournalId: string | null
  readonly createdAt: string
}

export interface LedgerEntryRecord {
  readonly id: string
  readonly journalId: string
  readonly accountId: string
  readonly direction: JournalDirection
  readonly amountRupiah: bigint
  readonly createdAt: string
}

export interface TopupRecord {
  id: string
  idempotencyKey: string
  studentId: string
  type: TopupType
  amountRupiah: bigint
  uniqueCode: number
  totalTransferRupiah: bigint
  status: TopupStatus
  bankAccountId: string | null
  bankMutationRef: string | null
  proofNote: string | null
  rejectionReason: string | null
  requiresMakerChecker: boolean
  createdByUserId: string
  checkedByUserId: string | null
  journalId: string | null
  receiptNo: string | null
  createdAt: string
  verifiedAt: string | null
}

export interface ReversalRequestRecord {
  id: string
  journalId: string
  reason: string
  requestedByUserId: string
  approvedByUserId: string | null
  reversalJournalId: string | null
  status: 'MENUNGGU' | 'DISETUJUI' | 'DITOLAK'
  rejectionReason: string | null
  createdAt: string
  decidedAt: string | null
}

export interface BankMutationRecord {
  id: string
  bankAccountId: string
  mutationRef: string
  amountRupiah: bigint
  description: string
  matchedTopupId: string | null
  importedAt: string
}

export interface BankWebhookEventRecord {
  id: string
  providerRef: string
  vaNumber: string
  bankCode: string
  amountRupiah: bigint
  status: string
  topupId: string | null
  processedAt: string
}

export interface StudentPinRecord {
  studentId: string
  pinHmac: string
  failedAttempts: number
  isLocked: boolean
  resetCount: number
  issuedByUserId: string
  lastChangedAt: string
  createdAt: string
}

export interface PinResetRequestRecord {
  id: string
  studentId: string
  kind: 'AKTIVASI_SANTRI' | 'RESET'
  pendingPinHmac: string | null
  reason: string
  status: PinResetStatus
  requestedByUserId: string
  confirmedByUserId: string | null
  rejectionReason: string | null
  notifiedAckByRequester: boolean
  createdAt: string
  decidedAt: string | null
}

export interface UmkmTransactionRecord {
  id: string
  idempotencyKey: string
  umkmId: string
  studentId: string
  amountRupiah: bigint
  itemNote: string | null
  status: UmkmTxStatus
  receiptNo: string
  journalId: string
  cashierUserId: string
  voidDeadlineAt: string
  voidedAt: string | null
  voidedByUserId: string | null
  voidReason: string | null
  voidJournalId: string | null
  createdAt: string
}

export interface UmkmCashSaleRecord {
  id: string
  umkmId: string
  amountRupiah: bigint
  note: string
  recordedByUserId: string
  createdAt: string
}

export interface PosTerminalRecord {
  id: string
  umkmId: string
  cashierUserId: string
  pairingPin: string | null
  pairingPinExpiresAt: string | null
  paired: boolean
  displayTokenHash: string | null
  pairedAt: string | null
  status: TerminalStatus
  studentId: string | null
  amountRupiah: bigint | null
  orderIdempotencyKey: string | null
  lastError: string | null
  lastReceipt: {
    receiptNo: string
    studentName: string
    amountRupiah: number
    remainingBalanceRupiah: number
    remainingDailyLimitRupiah: number
  } | null
  updatedAt: string
}

export interface AuditLogRecord {
  readonly id: string
  readonly actorUserId: string | null
  readonly actorUsername: string | null
  readonly actorRole: Role | null
  readonly action: string
  readonly targetType: string
  readonly targetId: string
  readonly terminal: string
  readonly reason: string | null
  readonly metadataJson: Record<string, unknown>
  readonly createdAt: string
}

export interface SystemPolicyRecord {
  pondokName: string
  pondokAddress: string
  defaultDailyLimitRupiah: bigint
  guardianMaxDailyLimitRupiah: bigint
  topupMakerCheckerThresholdRupiah: bigint
  largeTransactionThresholdRupiah: bigint
  cashSettlementExpiryMinutes: number
  autoDailyWaRecapEnabled: boolean
  dailyWaRecapHourWib: number
}

export interface StudentBillRecord {
  id: string
  billNo: string
  studentId: string
  category: BillCategory
  title: string
  periodLabel: string
  amountRupiah: bigint
  dueDate: string
  status: BillStatus
  paymentChannel: BillPaymentChannel | null
  journalId: string | null
  note: string | null
  createdByUserId: string
  paidByUserId: string | null
  createdAt: string
  paidAt: string | null
}

export interface StudentBiometricRecord {
  id: string
  studentId: string
  method: BiometricMethod
  label: string
  credentialId: string
  credentialHmac: string | null
  publicKeySpkiBase64: string | null
  failedAttempts: number
  isLocked: boolean
  status: BiometricStatus
  enrolledByUserId: string
  confirmedByUserId: string
  lastUsedAt: string | null
  createdAt: string
}

export interface BiometricEnrollRequestRecord {
  id: string
  studentId: string
  method: BiometricMethod
  label: string
  credentialId: string
  pendingCredentialHmac: string | null
  publicKeySpkiBase64: string | null
  note: string | null
  status: PinResetStatus
  requestedByUserId: string
  confirmedByUserId: string | null
  rejectionReason: string | null
  createdAt: string
  decidedAt: string | null
}

export interface BiometricChallengeRecord {
  id: string
  terminalId: string
  studentId: string
  challenge: string
  expiresAt: string
  used: boolean
}

export interface UmkmSettlementRecord {
  id: string
  settlementNo: string
  umkmId: string
  amountRupiah: bigint
  channel: SettlementChannel
  pickupSchedule: SettlementPickupSchedule
  digitalVoucherCode: string | null
  pickupExpiresAt: string | null
  note: string | null
  status: SettlementStatus
  requestedByUserId: string
  approvedByUserId: string | null
  cashHandedOverByUserId: string | null
  cashHandedOverAt: string | null
  rejectionReason: string | null
  journalId: string | null
  createdAt: string
  decidedAt: string | null
}

export interface PosShiftCloseRecord {
  id: string
  umkmId: string
  shiftDateWib: string
  closedByUserId: string
  studentSalesCount: number
  studentSalesRupiah: bigint
  voidCount: number
  cashSalesCount: number
  expectedCashRupiah: bigint
  actualCashRupiah: bigint
  discrepancyRupiah: bigint
  note: string | null
  closedAt: string
}

export interface WhatsappOutboxRecord {
  id: string
  studentId: string
  guardianId: string
  guardianName: string
  whatsappNumber: string
  eventType: string
  messageText: string
  status: WhatsappOutboxStatus
  attempts: number
  lastError: string | null
  createdAt: string
  sentAt: string | null
}

export interface CollectiveFundRecord {
  id: string
  name: string
  description: string
  targetAmountPerStudentRupiah: bigint
  targetClassId: string | null
  collectiveAccountId: string
  advanceAccountId: string
  createdByUserId: string
  createdAt: string
}

export interface CollectiveContributionRecord {
  id: string
  fundId: string
  studentId: string | null
  source: 'KAS_PONDOK' | 'REKENING_BANK' | 'DOMPET_SANTRI'
  authMethod: 'PIN_SANTRI' | 'TUNAI_LOKET' | 'ADMIN_POTONG'
  amountRupiah: bigint
  note: string
  journalId: string
  recordedByUserId: string
  createdAt: string
}

export interface CollectiveWithdrawalRecord {
  id: string
  withdrawalNo: string
  fundId: string
  channel: 'KAS_PONDOK' | 'REKENING_BANK'
  amountRupiah: bigint
  recipientName: string
  note: string
  status: CollectiveWithdrawalStatus
  requestedByUserId: string
  approvedByUserId: string | null
  completedByUserId: string | null
  rejectionReason: string | null
  journalId: string | null
  createdAt: string
  disbursedAt: string | null
  completedAt: string | null
}

export class InMemoryPondokStore {
  users = new Map<string, UserRecord>()
  sessions = new Map<string, SessionRecord>()
  academicYears = new Map<string, AcademicYearRecord>()
  classes = new Map<string, ClassRecord>()
  guardians = new Map<string, GuardianRecord>()
  students = new Map<string, StudentRecord>()
  umkmMerchants = new Map<string, UmkmRecord>()
  ledgerAccounts = new Map<string, LedgerAccountRecord>()
  ledgerJournals: LedgerJournalRecord[] = []
  journalByIdempotency = new Map<string, LedgerJournalRecord>()
  ledgerEntries: LedgerEntryRecord[] = []
  topups = new Map<string, TopupRecord>()
  reversalRequests = new Map<string, ReversalRequestRecord>()
  bankMutations = new Map<string, BankMutationRecord>()
  bankWebhookEvents = new Map<string, BankWebhookEventRecord>()
  studentPins = new Map<string, StudentPinRecord>()
  pinResetRequests = new Map<string, PinResetRequestRecord>()
  studentBiometrics = new Map<string, StudentBiometricRecord>()
  biometricEnrollRequests = new Map<string, BiometricEnrollRequestRecord>()
  biometricChallenges = new Map<string, BiometricChallengeRecord>()
  umkmTransactions = new Map<string, UmkmTransactionRecord>()
  umkmCashSales = new Map<string, UmkmCashSaleRecord>()
  umkmSettlements = new Map<string, UmkmSettlementRecord>()
  posShiftCloses = new Map<string, PosShiftCloseRecord>()
  whatsappOutbox: WhatsappOutboxRecord[] = []
  collectiveFunds = new Map<string, CollectiveFundRecord>()
  collectiveContributions: CollectiveContributionRecord[] = []
  collectiveWithdrawals = new Map<string, CollectiveWithdrawalRecord>()
  studentBills = new Map<string, StudentBillRecord>()
  posTerminals = new Map<string, PosTerminalRecord>()
  auditLogs: AuditLogRecord[] = []
  rateLimitMap = new Map<string, { count: number; resetAt: number }>()
  workerState: {
    lastRunAt: string | null
    lastDailyRecapWibDate: string | null
    totalSweptSettlements: number
    totalRetriedWa: number
  } = {
    lastRunAt: null,
    lastDailyRecapWibDate: null,
    totalSweptSettlements: 0,
    totalRetriedWa: 0,
  }
  policy: SystemPolicyRecord = {
    pondokName: 'Pondok TRX',
    pondokAddress: 'Kantin & Keuangan Pondok Pesantren',
    defaultDailyLimitRupiah: 25_000n,
    guardianMaxDailyLimitRupiah: 500_000n,
    topupMakerCheckerThresholdRupiah: 500_000n,
    largeTransactionThresholdRupiah: 50_000n,
    cashSettlementExpiryMinutes: 30,
    autoDailyWaRecapEnabled: true,
    dailyWaRecapHourWib: 20,
  }

  constructor() {
    this.ensureSystemAccounts()
  }

  ensureSystemAccounts() {
    const now = new Date().toISOString()
    if (!this.ledgerAccounts.has('acc_kas_pondok')) {
      this.ledgerAccounts.set('acc_kas_pondok', {
        id: 'acc_kas_pondok',
        type: 'KAS_PONDOK',
        ownerId: 'PONDOK',
        label: 'Kas Tunai Loket Keuangan',
        balanceRupiah: 0n,
        createdAt: now,
      })
    }
    if (!this.ledgerAccounts.has('acc_bank_bsi')) {
      this.ledgerAccounts.set('acc_bank_bsi', {
        id: 'acc_bank_bsi',
        type: 'REKENING_BANK',
        ownerId: 'PONDOK',
        label: 'Rekening Penampung Bank BSI Lembaga',
        balanceRupiah: 0n,
        createdAt: now,
      })
    }
    if (!this.ledgerAccounts.has('acc_tagihan_pondok')) {
      this.ledgerAccounts.set('acc_tagihan_pondok', {
        id: 'acc_tagihan_pondok',
        type: 'DOMPET_KOLEKTIF',
        ownerId: 'PONDOK_TAGIHAN',
        label: 'Dana Penerimaan Tagihan Pondok (SPP/Makan/Asrama)',
        balanceRupiah: 0n,
        createdAt: now,
      })
    }
    if (!this.users.has('usr_system_bank_api')) {
      this.users.set('usr_system_bank_api', {
        id: 'usr_system_bank_api',
        username: 'system.bank.va',
        fullName: 'API Bank Virtual Account (Otomatis)',
        role: 'OPERATOR_TEKNIS',
        passwordHash: 'disabled-system-account',
        totpSecret: null,
        totpEnabled: false,
        assignedClassIds: [],
        isActive: false,
        failedLoginAttempts: 0,
        lockedUntil: null,
        createdAt: now,
      })
    }
  }

  appendAudit(entry: Omit<AuditLogRecord, 'id' | 'createdAt'>): AuditLogRecord {
    const record: AuditLogRecord = Object.freeze({
      ...entry,
      id: `aud_${crypto.randomUUID()}`,
      createdAt: new Date().toISOString(),
    })
    this.auditLogs.push(record)
    return record
  }

  reset() {
    this.users.clear()
    this.sessions.clear()
    this.academicYears.clear()
    this.classes.clear()
    this.guardians.clear()
    this.students.clear()
    this.umkmMerchants.clear()
    this.ledgerAccounts.clear()
    this.ledgerJournals = []
    this.journalByIdempotency.clear()
    this.ledgerEntries = []
    this.topups.clear()
    this.reversalRequests.clear()
    this.bankMutations.clear()
    this.bankWebhookEvents.clear()
    this.studentPins.clear()
    this.pinResetRequests.clear()
    this.studentBiometrics.clear()
    this.biometricEnrollRequests.clear()
    this.biometricChallenges.clear()
    this.umkmTransactions.clear()
    this.umkmCashSales.clear()
    this.umkmSettlements.clear()
    this.posShiftCloses.clear()
    this.whatsappOutbox = []
    this.collectiveFunds.clear()
    this.collectiveContributions = []
    this.collectiveWithdrawals.clear()
    this.studentBills.clear()
    this.posTerminals.clear()
    this.auditLogs = []
    this.rateLimitMap.clear()
    this.workerState = {
      lastRunAt: null,
      lastDailyRecapWibDate: null,
      totalSweptSettlements: 0,
      totalRetriedWa: 0,
    }
    this.policy = {
      pondokName: 'Pondok TRX',
      pondokAddress: 'Kantin & Keuangan Pondok Pesantren',
      defaultDailyLimitRupiah: 25_000n,
      guardianMaxDailyLimitRupiah: 500_000n,
      topupMakerCheckerThresholdRupiah: 500_000n,
      largeTransactionThresholdRupiah: 50_000n,
      cashSettlementExpiryMinutes: 30,
      autoDailyWaRecapEnabled: true,
      dailyWaRecapHourWib: 20,
    }
    this.ensureSystemAccounts()
  }

  serializeSnapshot(): Record<string, unknown> {
    const replacer = (_key: string, value: unknown): unknown => {
      if (typeof value === 'bigint') {
        return { __bigint: value.toString() }
      }
      return value
    }

    const raw = {
      version: 5,
      users: Array.from(this.users.entries()),
      sessions: Array.from(this.sessions.entries()),
      academicYears: Array.from(this.academicYears.entries()),
      classes: Array.from(this.classes.entries()),
      guardians: Array.from(this.guardians.entries()),
      students: Array.from(this.students.entries()),
      umkmMerchants: Array.from(this.umkmMerchants.entries()),
      ledgerAccounts: Array.from(this.ledgerAccounts.entries()),
      ledgerJournals: this.ledgerJournals,
      ledgerEntries: this.ledgerEntries,
      topups: Array.from(this.topups.entries()),
      reversalRequests: Array.from(this.reversalRequests.entries()),
      bankMutations: Array.from(this.bankMutations.entries()),
      bankWebhookEvents: Array.from(this.bankWebhookEvents.entries()),
      studentPins: Array.from(this.studentPins.entries()),
      pinResetRequests: Array.from(this.pinResetRequests.entries()),
      studentBiometrics: Array.from(this.studentBiometrics.entries()),
      biometricEnrollRequests: Array.from(this.biometricEnrollRequests.entries()),
      biometricChallenges: Array.from(this.biometricChallenges.entries()),
      umkmTransactions: Array.from(this.umkmTransactions.entries()),
      umkmCashSales: Array.from(this.umkmCashSales.entries()),
      umkmSettlements: Array.from(this.umkmSettlements.entries()),
      posShiftCloses: Array.from(this.posShiftCloses.entries()),
      whatsappOutbox: this.whatsappOutbox,
      collectiveFunds: Array.from(this.collectiveFunds.entries()),
      collectiveContributions: this.collectiveContributions,
      collectiveWithdrawals: Array.from(this.collectiveWithdrawals.entries()),
      studentBills: Array.from(this.studentBills.entries()),
      posTerminals: Array.from(this.posTerminals.entries()),
      auditLogs: this.auditLogs,
      workerState: this.workerState,
      policy: this.policy,
    }

    return JSON.parse(JSON.stringify(raw, replacer)) as Record<string, unknown>
  }

  hydrateSnapshot(snapshot: unknown): void {
    if (!snapshot || typeof snapshot !== 'object') return

    const reviveBigInts = (input: unknown): unknown => {
      if (Array.isArray(input)) return input.map(reviveBigInts)
      if (input && typeof input === 'object') {
        const obj = input as Record<string, unknown>
        if (typeof obj.__bigint === 'string' && Object.keys(obj).length === 1) {
          return BigInt(obj.__bigint)
        }
        const out: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(obj)) {
          out[k] = reviveBigInts(v)
        }
        return out
      }
      return input
    }

    const data = reviveBigInts(snapshot) as Record<string, unknown>
    this.reset()

    const loadMap = <V>(target: Map<string, V>, rawEntries: unknown) => {
      if (!Array.isArray(rawEntries)) return
      target.clear()
      for (const pair of rawEntries) {
        if (Array.isArray(pair) && typeof pair[0] === 'string') {
          target.set(pair[0], pair[1] as V)
        }
      }
    }

    loadMap(this.users, data.users)
    loadMap(this.sessions, data.sessions)
    loadMap(this.academicYears, data.academicYears)
    loadMap(this.classes, data.classes)
    loadMap(this.guardians, data.guardians)
    loadMap(this.students, data.students)
    loadMap(this.umkmMerchants, data.umkmMerchants)
    loadMap(this.ledgerAccounts, data.ledgerAccounts)
    if (Array.isArray(data.ledgerJournals)) {
      this.ledgerJournals = data.ledgerJournals as LedgerJournalRecord[]
      this.journalByIdempotency.clear()
      for (const j of this.ledgerJournals) {
        this.journalByIdempotency.set(j.idempotencyKey, j)
      }
    }
    if (Array.isArray(data.ledgerEntries)) {
      this.ledgerEntries = data.ledgerEntries as LedgerEntryRecord[]
    }
    loadMap(this.topups, data.topups)
    loadMap(this.reversalRequests, data.reversalRequests)
    loadMap(this.bankMutations, data.bankMutations)
    loadMap(this.bankWebhookEvents, data.bankWebhookEvents)
    loadMap(this.studentPins, data.studentPins)
    loadMap(this.pinResetRequests, data.pinResetRequests)
    loadMap(this.studentBiometrics, data.studentBiometrics)
    loadMap(this.biometricEnrollRequests, data.biometricEnrollRequests)
    loadMap(this.biometricChallenges, data.biometricChallenges)
    loadMap(this.umkmTransactions, data.umkmTransactions)
    loadMap(this.umkmCashSales, data.umkmCashSales)
    loadMap(this.umkmSettlements, data.umkmSettlements)
    loadMap(this.posShiftCloses, data.posShiftCloses)
    if (Array.isArray(data.whatsappOutbox)) {
      this.whatsappOutbox = data.whatsappOutbox as WhatsappOutboxRecord[]
    }
    loadMap(this.collectiveFunds, data.collectiveFunds)
    if (Array.isArray(data.collectiveContributions)) {
      this.collectiveContributions = data.collectiveContributions as CollectiveContributionRecord[]
    }
    loadMap(this.collectiveWithdrawals, data.collectiveWithdrawals)
    loadMap(this.studentBills, data.studentBills)
    loadMap(this.posTerminals, data.posTerminals)
    if (Array.isArray(data.auditLogs)) {
      this.auditLogs = (data.auditLogs as AuditLogRecord[]).map((a) => Object.freeze(a))
    }
    if (data.workerState && typeof data.workerState === 'object') {
      const ws = data.workerState as Partial<typeof this.workerState>
      this.workerState = {
        lastRunAt: typeof ws.lastRunAt === 'string' ? ws.lastRunAt : null,
        lastDailyRecapWibDate:
          typeof ws.lastDailyRecapWibDate === 'string' ? ws.lastDailyRecapWibDate : null,
        totalSweptSettlements:
          typeof ws.totalSweptSettlements === 'number' ? ws.totalSweptSettlements : 0,
        totalRetriedWa: typeof ws.totalRetriedWa === 'number' ? ws.totalRetriedWa : 0,
      }
    }
    if (data.policy && typeof data.policy === 'object') {
      const p = data.policy as Partial<SystemPolicyRecord>
      this.policy = {
        pondokName: typeof p.pondokName === 'string' && p.pondokName ? p.pondokName : 'Pondok TRX',
        pondokAddress:
          typeof p.pondokAddress === 'string' && p.pondokAddress
            ? p.pondokAddress
            : 'Kantin & Keuangan Pondok Pesantren',
        defaultDailyLimitRupiah:
          typeof p.defaultDailyLimitRupiah === 'bigint' ? p.defaultDailyLimitRupiah : 25_000n,
        guardianMaxDailyLimitRupiah:
          typeof p.guardianMaxDailyLimitRupiah === 'bigint'
            ? p.guardianMaxDailyLimitRupiah
            : 500_000n,
        topupMakerCheckerThresholdRupiah:
          typeof p.topupMakerCheckerThresholdRupiah === 'bigint'
            ? p.topupMakerCheckerThresholdRupiah
            : 500_000n,
        largeTransactionThresholdRupiah:
          typeof p.largeTransactionThresholdRupiah === 'bigint'
            ? p.largeTransactionThresholdRupiah
            : 50_000n,
        cashSettlementExpiryMinutes:
          typeof p.cashSettlementExpiryMinutes === 'number' && p.cashSettlementExpiryMinutes >= 5
            ? p.cashSettlementExpiryMinutes
            : 30,
        autoDailyWaRecapEnabled:
          typeof p.autoDailyWaRecapEnabled === 'boolean' ? p.autoDailyWaRecapEnabled : true,
        dailyWaRecapHourWib:
          typeof p.dailyWaRecapHourWib === 'number' ? p.dailyWaRecapHourWib : 20,
      }
    }

    this.ensureSystemAccounts()
  }
}

export const memoryStore = new InMemoryPondokStore()
