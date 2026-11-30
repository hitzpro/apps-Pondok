-- Pondok TRX — Fase 2 Migration: Virtual Account Santri, PIN 4-Digit, dan POS UMKM

ALTER TABLE santri ADD COLUMN IF NOT EXISTS va_number TEXT UNIQUE;

CREATE TABLE IF NOT EXISTS pin_santri (
  student_id TEXT PRIMARY KEY REFERENCES santri(id),
  pin_hmac TEXT NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  is_locked BOOLEAN NOT NULL DEFAULT FALSE,
  reset_count INTEGER NOT NULL DEFAULT 0,
  issued_by_user_id TEXT NOT NULL REFERENCES pengguna_staf(id),
  last_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS permintaan_reset_pin (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES santri(id),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'MENUNGGU',
  requested_by_user_id TEXT NOT NULL REFERENCES pengguna_staf(id),
  confirmed_by_user_id TEXT REFERENCES pengguna_staf(id),
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS transaksi_umkm (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  umkm_id TEXT NOT NULL REFERENCES umkm(id),
  student_id TEXT NOT NULL REFERENCES santri(id),
  amount_rupiah BIGINT NOT NULL CHECK (amount_rupiah > 0),
  item_note TEXT,
  status TEXT NOT NULL DEFAULT 'SELESAI',
  receipt_no TEXT NOT NULL,
  journal_id TEXT NOT NULL REFERENCES jurnal(id),
  cashier_user_id TEXT NOT NULL REFERENCES pengguna_staf(id),
  void_deadline_at TIMESTAMPTZ NOT NULL,
  voided_at TIMESTAMPTZ,
  voided_by_user_id TEXT REFERENCES pengguna_staf(id),
  void_reason TEXT,
  void_journal_id TEXT REFERENCES jurnal(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS penjualan_tunai_umkm (
  id TEXT PRIMARY KEY,
  umkm_id TEXT NOT NULL REFERENCES umkm(id),
  amount_rupiah BIGINT NOT NULL CHECK (amount_rupiah > 0),
  note TEXT NOT NULL,
  recorded_by_user_id TEXT NOT NULL REFERENCES pengguna_staf(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
