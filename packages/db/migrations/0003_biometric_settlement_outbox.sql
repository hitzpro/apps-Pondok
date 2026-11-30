-- Pondok TRX — Fase 3 Migration: Biometrik Santri, Settlement UMKM, Tutup Shift, Antrean WhatsApp, dan Dompet Kolektif

ALTER TABLE permintaan_reset_pin
  ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'RESET',
  ADD COLUMN IF NOT EXISTS pending_pin_hmac TEXT,
  ADD COLUMN IF NOT EXISTS notified_ack_by_requester BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS terminal_pos (
  id TEXT PRIMARY KEY,
  umkm_id TEXT NOT NULL REFERENCES umkm(id),
  cashier_user_id TEXT NOT NULL REFERENCES pengguna_staf(id),
  pairing_pin TEXT,
  pairing_pin_expires_at TIMESTAMPTZ,
  paired BOOLEAN NOT NULL DEFAULT FALSE,
  display_token_hash TEXT,
  paired_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'IDLE',
  student_id TEXT REFERENCES santri(id),
  amount_rupiah BIGINT,
  order_idempotency_key TEXT,
  last_error TEXT,
  last_receipt JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS biometrik_santri (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES santri(id),
  method TEXT NOT NULL,
  label TEXT NOT NULL,
  credential_id TEXT NOT NULL UNIQUE,
  credential_hmac TEXT,
  public_key_spki_base64 TEXT,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  is_locked BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'AKTIF',
  enrolled_by_user_id TEXT NOT NULL REFERENCES pengguna_staf(id),
  confirmed_by_user_id TEXT NOT NULL REFERENCES pengguna_staf(id),
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS permintaan_biometrik (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES santri(id),
  method TEXT NOT NULL,
  label TEXT NOT NULL,
  credential_id TEXT NOT NULL,
  pending_credential_hmac TEXT,
  public_key_spki_base64 TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'MENUNGGU',
  requested_by_user_id TEXT NOT NULL REFERENCES pengguna_staf(id),
  confirmed_by_user_id TEXT REFERENCES pengguna_staf(id),
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS settlement_umkm (
  id TEXT PRIMARY KEY,
  settlement_no TEXT NOT NULL UNIQUE,
  umkm_id TEXT NOT NULL REFERENCES umkm(id),
  amount_rupiah BIGINT NOT NULL CHECK (amount_rupiah > 0),
  channel TEXT NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'MENUNGGU',
  requested_by_user_id TEXT NOT NULL REFERENCES pengguna_staf(id),
  approved_by_user_id TEXT REFERENCES pengguna_staf(id),
  rejection_reason TEXT,
  journal_id TEXT REFERENCES jurnal(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS tutup_shift_kasir (
  id TEXT PRIMARY KEY,
  umkm_id TEXT NOT NULL REFERENCES umkm(id),
  shift_date_wib TEXT NOT NULL,
  closed_by_user_id TEXT NOT NULL REFERENCES pengguna_staf(id),
  student_sales_count INTEGER NOT NULL,
  student_sales_rupiah BIGINT NOT NULL,
  void_count INTEGER NOT NULL,
  cash_sales_count INTEGER NOT NULL,
  expected_cash_rupiah BIGINT NOT NULL,
  actual_cash_rupiah BIGINT NOT NULL,
  discrepancy_rupiah BIGINT NOT NULL,
  note TEXT,
  closed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS antrean_whatsapp (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES santri(id),
  guardian_id TEXT NOT NULL REFERENCES wali(id),
  guardian_name TEXT NOT NULL,
  whatsapp_number TEXT NOT NULL,
  event_type TEXT NOT NULL,
  message_text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'TERJADWAL',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS dompet_kolektif (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  collective_account_id TEXT NOT NULL REFERENCES akun_ledger(id),
  advance_account_id TEXT NOT NULL REFERENCES akun_ledger(id),
  created_by_user_id TEXT NOT NULL REFERENCES pengguna_staf(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
