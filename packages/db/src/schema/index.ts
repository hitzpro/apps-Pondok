import {
  bigint,
  boolean,
  check,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'

export const academicYears = pgTable('tahun_ajaran', {
  id: text('id').primaryKey(),
  name: text('name').notNull().unique(),
  isActive: boolean('is_active').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const users = pgTable('pengguna_staf', {
  id: text('id').primaryKey(),
  username: text('username').notNull().unique(),
  fullName: text('full_name').notNull(),
  role: text('role').notNull(),
  passwordHash: text('password_hash').notNull(),
  totpSecret: text('totp_secret'),
  totpEnabled: boolean('totp_enabled').notNull().default(false),
  assignedClassIds: jsonb('assigned_class_ids').$type<string[]>().notNull().default([]),
  isActive: boolean('is_active').notNull().default(true),
  failedLoginAttempts: integer('failed_login_attempts').notNull().default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const sessions = pgTable('sesi', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const classes = pgTable('kelas', {
  id: text('id').primaryKey(),
  academicYearId: text('academic_year_id')
    .notNull()
    .references(() => academicYears.id),
  name: text('name').notNull().unique(),
  level: text('level').notNull(),
  gender: text('gender').notNull(),
  waliKelasUserId: text('wali_kelas_user_id').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const guardians = pgTable('wali', {
  id: text('id').primaryKey(),
  fullName: text('full_name').notNull(),
  whatsappNumber: text('whatsapp_number').notNull().unique(),
  whatsappVerified: boolean('whatsapp_verified').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const students = pgTable(
  'santri',
  {
    id: text('id').primaryKey(),
    nis: text('nis').notNull().unique(),
    fullName: text('full_name').notNull(),
    classId: text('class_id')
      .notNull()
      .references(() => classes.id),
    absenNo: integer('absen_no').notNull(),
    photoUrl: text('photo_url').notNull(),
    guardianId: text('guardian_id')
      .notNull()
      .references(() => guardians.id),
    status: text('status').notNull().default('AKTIF'),
    dailyLimitRupiah: bigint('daily_limit_rupiah', { mode: 'bigint' }).notNull(),
    vaNumber: text('va_number').notNull().unique(),
    ledgerAccountId: text('ledger_account_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('santri_kelas_absen_uq').on(table.classId, table.absenNo)],
)

export const umkmMerchants = pgTable('umkm', {
  id: text('id').primaryKey(),
  name: text('name').notNull().unique(),
  category: text('category').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  settlementRule: text('settlement_rule').notNull().default('HARIAN'),
  ledgerAccountId: text('ledger_account_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const ledgerAccounts = pgTable(
  'akun_ledger',
  {
    id: text('id').primaryKey(),
    type: text('type').notNull(),
    ownerId: text('owner_id').notNull(),
    label: text('label').notNull(),
    balanceRupiah: bigint('balance_rupiah', { mode: 'bigint' }).notNull().default(0n),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check('akun_ledger_non_negative', sql`${table.balanceRupiah} >= 0`)],
)

export const ledgerJournals = pgTable('jurnal', {
  id: text('id').primaryKey(),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  referenceType: text('reference_type').notNull(),
  referenceId: text('reference_id').notNull(),
  description: text('description').notNull(),
  reason: text('reason'),
  createdByUserId: text('created_by_user_id')
    .notNull()
    .references(() => users.id),
  approvedByUserId: text('approved_by_user_id').references(() => users.id),
  reversalOfJournalId: text('reversal_of_journal_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const ledgerEntries = pgTable(
  'entri_jurnal',
  {
    id: text('id').primaryKey(),
    journalId: text('journal_id')
      .notNull()
      .references(() => ledgerJournals.id),
    accountId: text('account_id')
      .notNull()
      .references(() => ledgerAccounts.id),
    direction: text('direction').notNull(),
    amountRupiah: bigint('amount_rupiah', { mode: 'bigint' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check('entri_jurnal_positive', sql`${table.amountRupiah} > 0`)],
)

export const topups = pgTable('topup', {
  id: text('id').primaryKey(),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  studentId: text('student_id')
    .notNull()
    .references(() => students.id),
  type: text('type').notNull(),
  amountRupiah: bigint('amount_rupiah', { mode: 'bigint' }).notNull(),
  uniqueCode: integer('unique_code').notNull().default(0),
  totalTransferRupiah: bigint('total_transfer_rupiah', { mode: 'bigint' }).notNull(),
  status: text('status').notNull().default('MENUNGGU'),
  bankAccountId: text('bank_account_id'),
  bankMutationRef: text('bank_mutation_ref'),
  proofNote: text('proof_note'),
  rejectionReason: text('rejection_reason'),
  requiresMakerChecker: boolean('requires_maker_checker').notNull().default(false),
  createdByUserId: text('created_by_user_id')
    .notNull()
    .references(() => users.id),
  checkedByUserId: text('checked_by_user_id').references(() => users.id),
  journalId: text('journal_id').references(() => ledgerJournals.id),
  receiptNo: text('receipt_no'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
})

export const studentPins = pgTable('pin_santri', {
  studentId: text('student_id')
    .primaryKey()
    .references(() => students.id),
  pinHmac: text('pin_hmac').notNull(),
  failedAttempts: integer('failed_attempts').notNull().default(0),
  isLocked: boolean('is_locked').notNull().default(false),
  resetCount: integer('reset_count').notNull().default(0),
  issuedByUserId: text('issued_by_user_id')
    .notNull()
    .references(() => users.id),
  lastChangedAt: timestamp('last_changed_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const pinResetRequests = pgTable('permintaan_reset_pin', {
  id: text('id').primaryKey(),
  studentId: text('student_id')
    .notNull()
    .references(() => students.id),
  kind: text('kind').notNull().default('RESET'),
  pendingPinHmac: text('pending_pin_hmac'),
  reason: text('reason').notNull(),
  status: text('status').notNull().default('MENUNGGU'),
  requestedByUserId: text('requested_by_user_id')
    .notNull()
    .references(() => users.id),
  confirmedByUserId: text('confirmed_by_user_id').references(() => users.id),
  rejectionReason: text('rejection_reason'),
  notifiedAckByRequester: boolean('notified_ack_by_requester').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
})

export const studentBiometrics = pgTable('biometrik_santri', {
  id: text('id').primaryKey(),
  studentId: text('student_id')
    .notNull()
    .references(() => students.id),
  method: text('method').notNull(),
  label: text('label').notNull(),
  credentialId: text('credential_id').notNull().unique(),
  credentialHmac: text('credential_hmac'),
  publicKeySpkiBase64: text('public_key_spki_base64'),
  failedAttempts: integer('failed_attempts').notNull().default(0),
  isLocked: boolean('is_locked').notNull().default(false),
  status: text('status').notNull().default('AKTIF'),
  enrolledByUserId: text('enrolled_by_user_id')
    .notNull()
    .references(() => users.id),
  confirmedByUserId: text('confirmed_by_user_id')
    .notNull()
    .references(() => users.id),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const biometricEnrollRequests = pgTable('permintaan_biometrik', {
  id: text('id').primaryKey(),
  studentId: text('student_id')
    .notNull()
    .references(() => students.id),
  method: text('method').notNull(),
  label: text('label').notNull(),
  credentialId: text('credential_id').notNull(),
  pendingCredentialHmac: text('pending_credential_hmac'),
  publicKeySpkiBase64: text('public_key_spki_base64'),
  note: text('note'),
  status: text('status').notNull().default('MENUNGGU'),
  requestedByUserId: text('requested_by_user_id')
    .notNull()
    .references(() => users.id),
  confirmedByUserId: text('confirmed_by_user_id').references(() => users.id),
  rejectionReason: text('rejection_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
})

export const umkmTransactions = pgTable('transaksi_umkm', {
  id: text('id').primaryKey(),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  umkmId: text('umkm_id')
    .notNull()
    .references(() => umkmMerchants.id),
  studentId: text('student_id')
    .notNull()
    .references(() => students.id),
  amountRupiah: bigint('amount_rupiah', { mode: 'bigint' }).notNull(),
  itemNote: text('item_note'),
  status: text('status').notNull().default('SELESAI'),
  receiptNo: text('receipt_no').notNull(),
  journalId: text('journal_id')
    .notNull()
    .references(() => ledgerJournals.id),
  cashierUserId: text('cashier_user_id')
    .notNull()
    .references(() => users.id),
  voidDeadlineAt: timestamp('void_deadline_at', { withTimezone: true }).notNull(),
  voidedAt: timestamp('voided_at', { withTimezone: true }),
  voidedByUserId: text('voided_by_user_id').references(() => users.id),
  voidReason: text('void_reason'),
  voidJournalId: text('void_journal_id').references(() => ledgerJournals.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const umkmCashSales = pgTable('penjualan_tunai_umkm', {
  id: text('id').primaryKey(),
  umkmId: text('umkm_id')
    .notNull()
    .references(() => umkmMerchants.id),
  amountRupiah: bigint('amount_rupiah', { mode: 'bigint' }).notNull(),
  note: text('note').notNull(),
  recordedByUserId: text('recorded_by_user_id')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const umkmSettlements = pgTable('settlement_umkm', {
  id: text('id').primaryKey(),
  settlementNo: text('settlement_no').notNull().unique(),
  umkmId: text('umkm_id')
    .notNull()
    .references(() => umkmMerchants.id),
  amountRupiah: bigint('amount_rupiah', { mode: 'bigint' }).notNull(),
  channel: text('channel').notNull(),
  pickupSchedule: text('pickup_schedule').notNull().default('AMBIL_SEKARANG_30_MENIT'),
  digitalVoucherCode: text('digital_voucher_code'),
  pickupExpiresAt: timestamp('pickup_expires_at', { withTimezone: true }),
  note: text('note'),
  status: text('status').notNull().default('MENUNGGU'),
  requestedByUserId: text('requested_by_user_id')
    .notNull()
    .references(() => users.id),
  approvedByUserId: text('approved_by_user_id').references(() => users.id),
  cashHandedOverByUserId: text('cash_handed_over_by_user_id').references(() => users.id),
  cashHandedOverAt: timestamp('cash_handed_over_at', { withTimezone: true }),
  rejectionReason: text('rejection_reason'),
  journalId: text('journal_id').references(() => ledgerJournals.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
})

export const posShiftCloses = pgTable('tutup_shift_kasir', {
  id: text('id').primaryKey(),
  umkmId: text('umkm_id')
    .notNull()
    .references(() => umkmMerchants.id),
  shiftDateWib: text('shift_date_wib').notNull(),
  closedByUserId: text('closed_by_user_id')
    .notNull()
    .references(() => users.id),
  studentSalesCount: integer('student_sales_count').notNull(),
  studentSalesRupiah: bigint('student_sales_rupiah', { mode: 'bigint' }).notNull(),
  voidCount: integer('void_count').notNull(),
  cashSalesCount: integer('cash_sales_count').notNull(),
  expectedCashRupiah: bigint('expected_cash_rupiah', { mode: 'bigint' }).notNull(),
  actualCashRupiah: bigint('actual_cash_rupiah', { mode: 'bigint' }).notNull(),
  discrepancyRupiah: bigint('discrepancy_rupiah', { mode: 'bigint' }).notNull(),
  note: text('note'),
  closedAt: timestamp('closed_at', { withTimezone: true }).notNull().defaultNow(),
})

export const whatsappOutbox = pgTable('antrean_whatsapp', {
  id: text('id').primaryKey(),
  studentId: text('student_id')
    .notNull()
    .references(() => students.id),
  guardianId: text('guardian_id')
    .notNull()
    .references(() => guardians.id),
  guardianName: text('guardian_name').notNull(),
  whatsappNumber: text('whatsapp_number').notNull(),
  eventType: text('event_type').notNull(),
  messageText: text('message_text').notNull(),
  status: text('status').notNull().default('TERJADWAL'),
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp('sent_at', { withTimezone: true }),
})

export const collectiveFunds = pgTable('dompet_kolektif', {
  id: text('id').primaryKey(),
  name: text('name').notNull().unique(),
  description: text('description').notNull(),
  targetAmountPerStudentRupiah: bigint('target_amount_per_student_rupiah', { mode: 'bigint' })
    .notNull()
    .default(0n),
  targetClassId: text('target_class_id').references(() => classes.id),
  collectiveAccountId: text('collective_account_id')
    .notNull()
    .references(() => ledgerAccounts.id),
  advanceAccountId: text('advance_account_id')
    .notNull()
    .references(() => ledgerAccounts.id),
  createdByUserId: text('created_by_user_id')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const collectiveContributions = pgTable('dompet_kolektif_setoran', {
  id: text('id').primaryKey(),
  fundId: text('fund_id')
    .notNull()
    .references(() => collectiveFunds.id),
  studentId: text('student_id').references(() => students.id),
  source: text('source').notNull(),
  authMethod: text('auth_method').notNull(),
  amountRupiah: bigint('amount_rupiah', { mode: 'bigint' }).notNull(),
  note: text('note').notNull(),
  journalId: text('journal_id')
    .notNull()
    .references(() => ledgerJournals.id),
  recordedByUserId: text('recorded_by_user_id')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const collectiveWithdrawals = pgTable('dompet_kolektif_penarikan', {
  id: text('id').primaryKey(),
  withdrawalNo: text('withdrawal_no').notNull().unique(),
  fundId: text('fund_id')
    .notNull()
    .references(() => collectiveFunds.id),
  channel: text('channel').notNull(),
  amountRupiah: bigint('amount_rupiah', { mode: 'bigint' }).notNull(),
  recipientName: text('recipient_name').notNull(),
  note: text('note').notNull(),
  status: text('status').notNull().default('MENUNGGU_KEUANGAN'),
  requestedByUserId: text('requested_by_user_id')
    .notNull()
    .references(() => users.id),
  approvedByUserId: text('approved_by_user_id').references(() => users.id),
  completedByUserId: text('completed_by_user_id').references(() => users.id),
  rejectionReason: text('rejection_reason'),
  journalId: text('journal_id').references(() => ledgerJournals.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  disbursedAt: timestamp('disbursed_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
})

export const auditLogs = pgTable('audit_log', {
  id: text('id').primaryKey(),
  actorUserId: text('actor_user_id'),
  actorUsername: text('actor_username'),
  actorRole: text('actor_role'),
  action: text('action').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id').notNull(),
  terminal: text('terminal').notNull(),
  reason: text('reason'),
  metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})