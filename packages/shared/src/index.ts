import { z } from 'zod'

export const healthSchema = z.object({ status: z.literal('ok') })
export type Health = z.infer<typeof healthSchema>

export const ROLES = [
  'ADMIN_KEUANGAN',
  'STAF_KEUANGAN',
  'WALI_KELAS',
  'UMKM',
  'PIMPINAN',
  'OPERATOR_TEKNIS',
  'WALI_SANTRI',
] as const
export type Role = (typeof ROLES)[number]

export const ROLES_REQUIRING_2FA: ReadonlySet<Role> = new Set([
  'ADMIN_KEUANGAN',
  'STAF_KEUANGAN',
  'OPERATOR_TEKNIS',
])

export const STUDENT_STATUSES = ['AKTIF', 'LULUS', 'KELUAR', 'PINDAH'] as const
export type StudentStatus = (typeof STUDENT_STATUSES)[number]

export const CLASS_GENDERS = ['PUTRA', 'PUTRI'] as const
export type ClassGender = (typeof CLASS_GENDERS)[number]

export const UMKM_CATEGORIES = ['KANTIN', 'LAUNDRY', 'KOPERASI'] as const
export type UmkmCategory = (typeof UMKM_CATEGORIES)[number]

export const LEDGER_ACCOUNT_TYPES = [
  'DOMPET_SANTRI',
  'DOMPET_KOLEKTIF',
  'HAK_UMKM',
  'KAS_PONDOK',
  'REKENING_BANK',
  'UANG_MUKA_KEGIATAN',
  'PENGELUARAN_KEGIATAN',
] as const
export type LedgerAccountType = (typeof LEDGER_ACCOUNT_TYPES)[number]

export const JOURNAL_DIRECTIONS = ['DEBIT', 'KREDIT'] as const
export type JournalDirection = (typeof JOURNAL_DIRECTIONS)[number]

export const TOPUP_TYPES = ['TUNAI', 'TRANSFER_VA', 'TRANSFER'] as const
export type TopupType = (typeof TOPUP_TYPES)[number]

export const TOPUP_STATUSES = ['MENUNGGU', 'TERVERIFIKASI', 'DITOLAK'] as const
export type TopupStatus = (typeof TOPUP_STATUSES)[number]

export const SIMULATED_BANKS = ['BSI', 'BRI', 'MANDIRI'] as const
export type SimulatedBank = (typeof SIMULATED_BANKS)[number]

export const PIN_RESET_STATUSES = ['MENUNGGU', 'DISETUJUI', 'DITOLAK'] as const
export type PinResetStatus = (typeof PIN_RESET_STATUSES)[number]

export const PIN_REQUEST_KINDS = ['AKTIVASI_SANTRI', 'RESET'] as const
export type PinRequestKind = (typeof PIN_REQUEST_KINDS)[number]

export const UMKM_TX_STATUSES = ['SELESAI', 'DIBATALKAN'] as const
export type UmkmTxStatus = (typeof UMKM_TX_STATUSES)[number]

const SAFE_RASTER_DATA_URL_REGEX = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/

export function isValidStudentPhotoUrl(val: string): boolean {
  const trimmed = val.trim()
  if (!trimmed) return true
  if (
    trimmed.startsWith('/foto-placeholder/') ||
    trimmed.startsWith('/foto/') ||
    trimmed.startsWith('/api/media/photos/')
  ) {
    return trimmed.length <= 500 && !/[\s<>"'`]/.test(trimmed)
  }
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed.length <= 500 && !/[\s<>"'`]/.test(trimmed)
  }
  if (trimmed.startsWith('data:image/')) {
    return trimmed.length <= 450_000 && SAFE_RASTER_DATA_URL_REGEX.test(trimmed)
  }
  return false
}

export const bootstrapAdminSchema = z.object({
  username: z.string().trim().min(3).max(40).regex(/^[a-zA-Z0-9._-]+$/),
  fullName: z.string().trim().min(2).max(100),
  password: z.string().min(8).max(128),
})

export const loginSchema = z.object({
  username: z.string().trim().min(1),
  password: z.string().min(1),
  totpCode: z.string().trim().optional(),
})

export const verifyTotpSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, 'Kode TOTP harus 6 digit'),
})

export const createUserSchema = z.object({
  username: z.string().trim().min(3).max(40).regex(/^[a-zA-Z0-9._-]+$/),
  fullName: z.string().trim().min(2).max(100),
  role: z.enum(ROLES),
  password: z.string().min(8).max(128),
  assignedClassIds: z.array(z.string().min(1)).default([]),
  guardianId: z.string().min(1).nullable().optional(),
})

export const updateUserAssignmentsSchema = z.object({
  assignedClassIds: z.array(z.string().min(1)),
  isActive: z.boolean().optional(),
  guardianId: z.string().min(1).nullable().optional(),
})

export const createAcademicYearSchema = z.object({
  name: z.string().trim().min(4).max(30),
  isActive: z.boolean().default(true),
})

export const createClassSchema = z.object({
  academicYearId: z.string().min(1),
  name: z.string().trim().min(2).max(50),
  level: z.string().trim().min(1).max(30),
  gender: z.enum(CLASS_GENDERS),
  waliKelasUserId: z.string().optional().nullable(),
})

export const createGuardianSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  whatsappNumber: z
    .string()
    .trim()
    .regex(/^(\+?62|0)8[1-9][0-9]{6,11}$/, 'Nomor WhatsApp Indonesia tidak valid'),
  whatsappVerified: z.boolean().default(true),
})

export const createStudentSchema = z.object({
  nis: z.string().trim().min(3).max(30),
  fullName: z.string().trim().min(2).max(100),
  classId: z.string().min(1),
  absenNo: z.number().int().min(1).max(200),
  photoUrl: z
    .string()
    .trim()
    .max(450_000, 'Ukuran foto terlalu besar (maksimal ~300 KB)')
    .refine(isValidStudentPhotoUrl, 'Format URL atau file foto harus http(s) atau gambar JPG/PNG/WebP'),
  guardianId: z.string().min(1),
  status: z.enum(STUDENT_STATUSES).default('AKTIF'),
  dailyLimitRupiah: z.number().int().min(0).max(5_000_000).optional(),
})

export const updateStudentPhotoSchema = z.object({
  photoUrl: z
    .string()
    .trim()
    .max(450_000, 'Ukuran foto terlalu besar (maksimal ~300 KB)')
    .refine(isValidStudentPhotoUrl, 'Format URL atau file foto harus http(s) atau gambar JPG/PNG/WebP'),
})

export const updateStudentStatusSchema = z.object({
  status: z.enum(STUDENT_STATUSES),
  reason: z.string().trim().min(3).max(300),
})

export const createUmkmSchema = z.object({
  name: z.string().trim().min(2).max(100),
  category: z.enum(UMKM_CATEGORIES),
  userId: z.string().min(1),
  settlementRule: z.string().trim().min(2).max(100).default('HARIAN'),
})

export const csvImportSchema = z.object({
  csvText: z.string().min(1).max(500_000),
})

export const createTopupSchema = z.object({
  studentId: z.string().min(1),
  type: z.enum(TOPUP_TYPES),
  amountRupiah: z.number().int().min(1000).max(50_000_000),
  bankAccountId: z.string().optional(),
  proofNote: z.string().trim().max(300).optional(),
  idempotencyKey: z.string().trim().min(8).max(128),
})

export const simulateVaTopupSchema = z.object({
  vaNumber: z.string().trim().min(6).max(32),
  amountRupiah: z.number().int().min(1000).max(50_000_000),
  bankCode: z.enum(SIMULATED_BANKS).default('BSI'),
  outcome: z.enum(['SETTLEMENT', 'FAILED']).default('SETTLEMENT'),
  senderNote: z.string().trim().max(200).optional(),
})

export const bankVaWebhookSchema = z.object({
  providerRef: z.string().trim().min(4).max(128),
  vaNumber: z.string().trim().min(6).max(32),
  bankCode: z.enum(SIMULATED_BANKS).default('BSI'),
  amountRupiah: z.number().int().min(1000).max(50_000_000),
  status: z.enum(['SETTLEMENT', 'FAILED', 'EXPIRED']),
  paidAt: z.string().trim().optional(),
  senderNote: z.string().trim().max(200).optional(),
})

export const verifyTopupSchema = z.object({
  bankMutationRef: z.string().trim().max(120).optional(),
  note: z.string().trim().max(300).optional(),
})

export const rejectTopupSchema = z.object({
  reason: z.string().trim().min(3).max(300),
})

export const requestReversalSchema = z.object({
  journalId: z.string().min(1),
  reason: z.string().trim().min(5).max(300),
})

export const updatePolicySchema = z.object({
  defaultDailyLimitRupiah: z.number().int().min(1000).max(5_000_000),
  topupMakerCheckerThresholdRupiah: z.number().int().min(10_000).max(50_000_000),
  largeTransactionThresholdRupiah: z.number().int().min(5_000).max(10_000_000),
})

export const issuePinSchema = z.object({
  studentId: z.string().min(1),
})

export const requestPinResetSchema = z.object({
  studentId: z.string().min(1),
  reason: z.string().trim().min(5).max(300),
})

export const requestPinActivationSchema = z.object({
  studentId: z.string().min(1),
  pin: z.string().trim().regex(/^\d{4}$/, 'PIN santri harus 4 digit angka'),
  confirmPin: z.string().trim().regex(/^\d{4}$/, 'Konfirmasi PIN harus 4 digit angka'),
  reason: z.string().trim().max(300).optional(),
})

export const rejectPinResetSchema = z.object({
  reason: z.string().trim().min(3).max(300),
})

export const posCheckoutSchema = z.object({
  umkmId: z.string().min(1),
  studentId: z.string().min(1),
  amountRupiah: z.number().int().min(500).max(5_000_000),
  pin: z.string().trim().regex(/^\d{4}$/, 'PIN harus 4 digit angka'),
  itemNote: z.string().trim().max(200).optional(),
  idempotencyKey: z.string().trim().min(8).max(128),
})

export const posVoidSchema = z.object({
  reason: z.string().trim().min(5).max(300),
})

export const posCashSaleSchema = z.object({
  umkmId: z.string().min(1),
  amountRupiah: z.number().int().min(500).max(50_000_000),
  note: z.string().trim().min(2).max(200),
})

export const CASH_BUYER_CATEGORIES = [
  'Tamu',
  'Wali Murid',
  'Ustadz / Pengurus',
  'Pegawai / Staf',
  'Pembeli Umum',
] as const
export type CashBuyerCategory = (typeof CASH_BUYER_CATEGORIES)[number]

export const TERMINAL_STATUSES = ['IDLE', 'AWAITING_PIN', 'PAID'] as const
export type TerminalStatus = (typeof TERMINAL_STATUSES)[number]

export const terminalGeneratePinSchema = z.object({
  umkmId: z.string().min(1),
})

export const terminalPairSchema = z.object({
  pairingPin: z.string().trim().regex(/^\d{6}$/, 'PIN koneksi harus 6 digit angka'),
})

export const terminalLockOrderSchema = z.object({
  umkmId: z.string().min(1),
  studentId: z.string().min(1),
  amountRupiah: z.number().int().min(500).max(5_000_000),
})

export const terminalSubmitPinSchema = z.object({
  pin: z.string().trim().regex(/^\d{4}$/, 'PIN santri harus 4 digit angka'),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
})

export const BIOMETRIC_METHODS = ['WEBAUTHN_PASSKEY', 'RFID_NFC', 'FINGERPRINT_USB'] as const
export type BiometricMethod = (typeof BIOMETRIC_METHODS)[number]

export const BIOMETRIC_STATUSES = ['AKTIF', 'NONAKTIF'] as const
export type BiometricStatus = (typeof BIOMETRIC_STATUSES)[number]

export const enrollBiometricRequestSchema = z.object({
  studentId: z.string().min(1),
  method: z.enum(BIOMETRIC_METHODS),
  label: z.string().trim().min(2).max(80),
  credentialId: z.string().trim().min(4).max(512),
  tokenSecret: z.string().trim().min(4).max(512).optional(),
  publicKeySpkiBase64: z.string().trim().min(16).max(2048).optional(),
  note: z.string().trim().max(300).optional(),
})

export const rejectBiometricRequestSchema = z.object({
  reason: z.string().trim().min(3).max(300),
})

export const biometricChallengeSchema = z.object({
  umkmId: z.string().min(1).optional(),
})

export const submitBiometricAuthSchema = z.object({
  challengeId: z.string().min(1),
  credentialId: z.string().trim().min(4).max(512),
  tokenSecret: z.string().trim().min(4).max(512).optional(),
  clientDataJsonBase64: z.string().trim().optional(),
  authenticatorDataBase64: z.string().trim().optional(),
  signatureBase64: z.string().trim().optional(),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
})

export const cashierBiometricCheckoutSchema = z.object({
  umkmId: z.string().min(1),
  studentId: z.string().min(1),
  amountRupiah: z.number().int().min(500).max(5_000_000),
  challengeId: z.string().min(1),
  credentialId: z.string().trim().min(4).max(512),
  tokenSecret: z.string().trim().min(4).max(512).optional(),
  clientDataJsonBase64: z.string().trim().optional(),
  authenticatorDataBase64: z.string().trim().optional(),
  signatureBase64: z.string().trim().optional(),
  idempotencyKey: z.string().trim().min(8).max(128),
})

export const SETTLEMENT_CHANNELS = ['KAS_PONDOK', 'REKENING_BANK'] as const
export type SettlementChannel = (typeof SETTLEMENT_CHANNELS)[number]

export const SETTLEMENT_PICKUP_SCHEDULES = [
  'AMBIL_SEKARANG_30_MENIT',
  'TRANSFER_LANGSUNG',
  'SORE_H_MINUS_1',
  'JAM_LOKET_09',
] as const
export type SettlementPickupSchedule = (typeof SETTLEMENT_PICKUP_SCHEDULES)[number]

export const SETTLEMENT_STATUSES = [
  'MENUNGGU',
  'SIAP_DIAMBIL',
  'DISETUJUI',
  'DITOLAK',
  'KADALUWARSA',
] as const
export type SettlementStatus = (typeof SETTLEMENT_STATUSES)[number]

export const createSettlementSchema = z.object({
  umkmId: z.string().min(1),
  amountRupiah: z.number().int().min(1000).max(500_000_000),
  channel: z.enum(SETTLEMENT_CHANNELS),
  pickupSchedule: z.enum(SETTLEMENT_PICKUP_SCHEDULES).optional(),
  note: z.string().trim().max(300).optional(),
})

export const handoverSettlementSchema = z.object({
  pickupCode: z.string().trim().max(20).optional(),
  note: z.string().trim().max(200).optional(),
})

export const rejectSettlementSchema = z.object({
  reason: z.string().trim().min(3).max(300),
})

export const closeShiftSchema = z.object({
  umkmId: z.string().min(1),
  actualCashRupiah: z.number().int().min(0).max(500_000_000),
  note: z.string().trim().max(300).optional(),
})

export const WHATSAPP_OUTBOX_STATUSES = ['TERJADWAL', 'TERKIRIM_SIMULASI', 'GAGAL'] as const
export type WhatsappOutboxStatus = (typeof WHATSAPP_OUTBOX_STATUSES)[number]

export const createCollectiveFundSchema = z.object({
  name: z.string().trim().min(3).max(100),
  description: z.string().trim().min(3).max(300),
  targetAmountPerStudentRupiah: z.number().int().min(0).max(50_000_000).optional(),
  targetClassId: z.string().min(1).nullable().optional(),
})

export const collectiveContributionSchema = z.object({
  source: z.enum(['KAS_PONDOK', 'REKENING_BANK', 'DOMPET_SANTRI']),
  studentId: z.string().min(1).optional(),
  amountRupiah: z.number().int().min(500).max(50_000_000),
  note: z.string().trim().min(2).max(200),
})

export const collectivePinPaySchema = z.object({
  studentId: z.string().min(1),
  amountRupiah: z.number().int().min(500).max(50_000_000),
  pin: z.string().trim().regex(/^\d{4}$/, 'PIN santri harus 4 digit angka'),
  note: z.string().trim().max(200).optional(),
})

export const COLLECTIVE_WITHDRAWAL_STATUSES = [
  'MENUNGGU_KEUANGAN',
  'DICAIRKAN',
  'SELESAI',
  'DITOLAK',
] as const
export type CollectiveWithdrawalStatus = (typeof COLLECTIVE_WITHDRAWAL_STATUSES)[number]

export const requestCollectiveWithdrawalSchema = z.object({
  channel: z.enum(['KAS_PONDOK', 'REKENING_BANK']),
  amountRupiah: z.number().int().min(1000).max(50_000_000),
  recipientName: z.string().trim().min(2).max(100),
  note: z.string().trim().min(2).max(200),
  disburseImmediately: z.boolean().optional(),
})

export const rejectCollectiveWithdrawalSchema = z.object({
  reason: z.string().trim().min(3).max(300),
})

export const collectiveAdvanceSchema = z.object({
  channel: z.enum(['KAS_PONDOK', 'REKENING_BANK']),
  amountRupiah: z.number().int().min(1000).max(50_000_000),
  note: z.string().trim().min(3).max(200),
})

export const collectiveSettleSchema = z.object({
  amountRupiah: z.number().int().min(1000).max(50_000_000),
  note: z.string().trim().min(3).max(200),
})

export const guardianTopupTransferSchema = z.object({
  studentId: z.string().min(1),
  amountRupiah: z.number().int().min(10_000).max(50_000_000),
  bankCode: z.enum(SIMULATED_BANKS).default('BSI'),
  note: z.string().trim().max(200).optional(),
  idempotencyKey: z.string().trim().min(8).max(128),
})

export const guardianDailyLimitSchema = z.object({
  dailyLimitRupiah: z.number().int().min(5_000).max(5_000_000),
})

export const guardianToggleLockSchema = z.object({
  locked: z.boolean(),
  reason: z.string().trim().max(200).optional(),
})

export const BILL_CATEGORIES = ['SPP', 'UANG_MAKAN', 'ASRAMA', 'LAUNDRY', 'LAINNYA'] as const
export type BillCategory = (typeof BILL_CATEGORIES)[number]

export const BILL_STATUSES = ['BELUM_BAYAR', 'LUNAS', 'DIBATALKAN'] as const
export type BillStatus = (typeof BILL_STATUSES)[number]

export const BILL_PAYMENT_CHANNELS = ['DOMPET_SANTRI', 'TUNAI_LOKET', 'VA_TRANSFER'] as const
export type BillPaymentChannel = (typeof BILL_PAYMENT_CHANNELS)[number]

export const WA_GATEWAY_PROVIDERS = ['generic', 'fonnte', 'wablas', 'meta'] as const
export type WaGatewayProvider = (typeof WA_GATEWAY_PROVIDERS)[number]

export const createBulkBillsSchema = z.object({
  category: z.enum(BILL_CATEGORIES),
  title: z.string().trim().min(3).max(120),
  periodLabel: z.string().trim().min(2).max(40),
  amountRupiah: z.number().int().min(1000).max(50_000_000),
  dueDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Format tanggal jatuh tempo wajib YYYY-MM-DD'),
  targetClassId: z.string().min(1).nullable().optional(),
  targetStudentId: z.string().min(1).nullable().optional(),
})

export const payBillSchema = z.object({
  channel: z.enum(BILL_PAYMENT_CHANNELS).default('DOMPET_SANTRI'),
  note: z.string().trim().max(200).optional(),
})

export const promoteClassSchema = z.object({
  fromClassId: z.string().min(1),
  toClassId: z.string().min(1),
  note: z.string().trim().max(200).optional(),
})

export const graduateStudentSchema = z.object({
  studentId: z.string().min(1),
  newStatus: z.enum(['LULUS', 'KELUAR', 'PINDAH']).default('LULUS'),
  refundChannel: z.enum(['KAS_PONDOK', 'REKENING_BANK']).default('KAS_PONDOK'),
  reason: z.string().trim().min(3).max(300),
})

export const updateExtendedPolicySchema = z.object({
  pondokName: z.string().trim().min(2).max(100),
  pondokAddress: z.string().trim().min(2).max(200),
  defaultDailyLimitRupiah: z.number().int().min(1000).max(5_000_000),
  guardianMaxDailyLimitRupiah: z.number().int().min(10_000).max(5_000_000),
  topupMakerCheckerThresholdRupiah: z.number().int().min(10_000).max(50_000_000),
  largeTransactionThresholdRupiah: z.number().int().min(5_000).max(10_000_000),
  cashSettlementExpiryMinutes: z.number().int().min(5).max(1440),
  autoDailyWaRecapEnabled: z.boolean(),
  dailyWaRecapHourWib: z.number().int().min(0).max(23),
})

export function formatRupiah(amount: number | bigint | string): string {
  const num = typeof amount === 'bigint' ? Number(amount) : Number(amount)
  if (!Number.isFinite(num)) return 'Rp 0'
  return `Rp ${num.toLocaleString('id-ID')}`
}

export function getWibDateKey(date: Date | string = new Date()): string {
  const d = typeof date === 'string' ? new Date(date) : date
  if (Number.isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d)
}

export function getWibHour(date: Date = new Date()): number {
  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    hour12: false,
  }).format(date)
  const n = Number(formatted)
  return Number.isFinite(n) ? n % 24 : 0
}

export function formatWib(isoString: string): string {
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) return isoString
  return (
    new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(date) + ' WIB'
  )
}