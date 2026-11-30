-- Pondok TRX — Migrasi Awal Fase 1
-- Menegakkan append-only pada jurnal, entri_jurnal, dan audit_log serta saldo non-negatif.

CREATE TABLE IF NOT EXISTS tahun_ajaran (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pengguna_staf (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  totp_secret TEXT,
  totp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  assigned_class_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  failed_login_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sesi (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES pengguna_staf(id),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS kelas (
  id TEXT PRIMARY KEY,
  academic_year_id TEXT NOT NULL REFERENCES tahun_ajaran(id),
  name TEXT NOT NULL UNIQUE,
  level TEXT NOT NULL,
  gender TEXT NOT NULL CHECK (gender IN ('PUTRA', 'PUTRI')),
  wali_kelas_user_id TEXT REFERENCES pengguna_staf(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS wali (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  whatsapp_number TEXT NOT NULL UNIQUE,
  whatsapp_verified BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS akun_ledger (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  label TEXT NOT NULL,
  balance_rupiah BIGINT NOT NULL DEFAULT 0 CHECK (balance_rupiah >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS santri (
  id TEXT PRIMARY KEY,
  nis TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  class_id TEXT NOT NULL REFERENCES kelas(id),
  absen_no INTEGER NOT NULL CHECK (absen_no > 0),
  photo_url TEXT NOT NULL,
  guardian_id TEXT NOT NULL REFERENCES wali(id),
  status TEXT NOT NULL DEFAULT 'AKTIF' CHECK (status IN ('AKTIF', 'LULUS', 'KELUAR', 'PINDAH')),
  daily_limit_rupiah BIGINT NOT NULL CHECK (daily_limit_rupiah >= 0),
  ledger_account_id TEXT NOT NULL REFERENCES akun_ledger(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (class_id, absen_no)
);

CREATE TABLE IF NOT EXISTS umkm (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL CHECK (category IN ('KANTIN', 'LAUNDRY', 'KOPERASI')),
  user_id TEXT NOT NULL REFERENCES pengguna_staf(id),
  settlement_rule TEXT NOT NULL DEFAULT 'HARIAN',
  ledger_account_id TEXT NOT NULL REFERENCES akun_ledger(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS jurnal (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  reference_type TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  description TEXT NOT NULL,
  reason TEXT,
  created_by_user_id TEXT NOT NULL REFERENCES pengguna_staf(id),
  approved_by_user_id TEXT REFERENCES pengguna_staf(id),
  reversal_of_journal_id TEXT REFERENCES jurnal(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS entri_jurnal (
  id TEXT PRIMARY KEY,
  journal_id TEXT NOT NULL REFERENCES jurnal(id),
  account_id TEXT NOT NULL REFERENCES akun_ledger(id),
  direction TEXT NOT NULL CHECK (direction IN ('DEBIT', 'KREDIT')),
  amount_rupiah BIGINT NOT NULL CHECK (amount_rupiah > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS topup (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  student_id TEXT NOT NULL REFERENCES santri(id),
  type TEXT NOT NULL CHECK (type IN ('TUNAI', 'TRANSFER')),
  amount_rupiah BIGINT NOT NULL CHECK (amount_rupiah > 0),
  unique_code INTEGER NOT NULL DEFAULT 0,
  total_transfer_rupiah BIGINT NOT NULL CHECK (total_transfer_rupiah > 0),
  status TEXT NOT NULL DEFAULT 'MENUNGGU' CHECK (status IN ('MENUNGGU', 'TERVERIFIKASI', 'DITOLAK')),
  bank_account_id TEXT REFERENCES akun_ledger(id),
  bank_mutation_ref TEXT,
  proof_note TEXT,
  rejection_reason TEXT,
  requires_maker_checker BOOLEAN NOT NULL DEFAULT FALSE,
  created_by_user_id TEXT NOT NULL REFERENCES pengguna_staf(id),
  checked_by_user_id TEXT REFERENCES pengguna_staf(id),
  journal_id TEXT REFERENCES jurnal(id),
  receipt_no TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  verified_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT,
  actor_username TEXT,
  actor_role TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  terminal TEXT NOT NULL,
  reason TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Trigger append-only: melarang UPDATE dan DELETE pada jurnal, entri_jurnal, dan audit_log
CREATE OR REPLACE FUNCTION forbid_append_only_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Tabel % bersifat append-only: UPDATE dan DELETE dilarang', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_jurnal_append_only ON jurnal;
CREATE TRIGGER trg_jurnal_append_only
BEFORE UPDATE OR DELETE ON jurnal
FOR EACH ROW EXECUTE FUNCTION forbid_append_only_mutation();

DROP TRIGGER IF EXISTS trg_entri_jurnal_append_only ON entri_jurnal;
CREATE TRIGGER trg_entri_jurnal_append_only
BEFORE UPDATE OR DELETE ON entri_jurnal
FOR EACH ROW EXECUTE FUNCTION forbid_append_only_mutation();

DROP TRIGGER IF EXISTS trg_audit_log_append_only ON audit_log;
CREATE TRIGGER trg_audit_log_append_only
BEFORE UPDATE OR DELETE ON audit_log
FOR EACH ROW EXECUTE FUNCTION forbid_append_only_mutation();
