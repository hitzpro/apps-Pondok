ALTER TABLE settlement_umkm
  ADD COLUMN IF NOT EXISTS pickup_expires_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS dompet_kolektif_penarikan (
  id TEXT PRIMARY KEY,
  withdrawal_no TEXT NOT NULL UNIQUE,
  fund_id TEXT NOT NULL REFERENCES dompet_kolektif(id),
  channel TEXT NOT NULL,
  amount_rupiah BIGINT NOT NULL,
  recipient_name TEXT NOT NULL,
  note TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'MENUNGGU_KEUANGAN',
  requested_by_user_id TEXT NOT NULL REFERENCES users(id),
  approved_by_user_id TEXT REFERENCES users(id),
  completed_by_user_id TEXT REFERENCES users(id),
  rejection_reason TEXT,
  journal_id TEXT REFERENCES ledger_journals(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  disbursed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ
);
