-- Pondok TRX — Migration 0004: Jadwal Pengambilan & Voucher Digital Settlement UMKM + Target & Riwayat Setoran Dompet Kolektif

ALTER TABLE settlement_umkm
  ADD COLUMN IF NOT EXISTS pickup_schedule TEXT NOT NULL DEFAULT 'SORE_H_MINUS_1',
  ADD COLUMN IF NOT EXISTS digital_voucher_code TEXT,
  ADD COLUMN IF NOT EXISTS cash_handed_over_by_user_id TEXT REFERENCES pengguna_staf(id),
  ADD COLUMN IF NOT EXISTS cash_handed_over_at TIMESTAMPTZ;

ALTER TABLE dompet_kolektif
  ADD COLUMN IF NOT EXISTS target_amount_per_student_rupiah BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS target_class_id TEXT REFERENCES kelas(id);

CREATE TABLE IF NOT EXISTS dompet_kolektif_setoran (
  id TEXT PRIMARY KEY,
  fund_id TEXT NOT NULL REFERENCES dompet_kolektif(id),
  student_id TEXT REFERENCES santri(id),
  source TEXT NOT NULL,
  auth_method TEXT NOT NULL,
  amount_rupiah BIGINT NOT NULL CHECK (amount_rupiah > 0),
  note TEXT NOT NULL,
  journal_id TEXT NOT NULL REFERENCES jurnal(id),
  recorded_by_user_id TEXT NOT NULL REFERENCES pengguna_staf(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
