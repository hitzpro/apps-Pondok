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
  reason: text('reason').notNull(),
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